#!/bin/sh
# Builds ffmpeg, ffprobe and whisper-cli from the official source releases, for Apple Silicon.
# Every download is checked against a pinned SHA-256. Nothing prebuilt goes into these programs.
# This is also the "corresponding source" and the means to relink that the LGPL asks for.
#
# Needs Xcode command line tools, python3 and pkg-config. The other tools stay inside the work folder.
# Usage: scripts/engines.sh [work folder]    Result: <work folder>/out
set -eu
FFMPEG=9.1 FREETYPE=2.15.0 FRIBIDI=1.0.18 HARFBUZZ=15.2.0 LIBASS=0.17.5 WHISPER=1.9.6
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "${1:-.build/engines}"
work="$(cd "${1:-.build/engines}" && pwd)"
src="$work/src" prefix="$work/prefix" out="$work/out" tools="$work/tools"
jobs="$(sysctl -n hw.ncpu)"
rm -rf "$src" "$prefix" "$out" "$tools"
mkdir -p "$work/get" "$src" "$prefix" "$out"

fetch() { # name-version, extension, sha256, url
	file="$work/get/$1.tar.$2"
	[ -f "$file" ] || curl -fsSL --proto '=https' --retry 3 -o "$file" "$4"
	if [ "$(shasum -a 256 "$file" | cut -d' ' -f1)" != "$3" ]; then
		rm -f "$file"
		echo "Checksum mismatch $1" >&2
		exit 1
	fi
	tar -xf "$file" -C "$src"
}
fetch "ffmpeg-$FFMPEG" xz 1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433 \
	"https://ffmpeg.org/releases/ffmpeg-$FFMPEG.tar.xz"
fetch "freetype-$FREETYPE" xz 93cd47eb719c325107f2d3cf087d06299e944c3b48a40b55537302304dea1dd5 \
	"https://download.savannah.gnu.org/releases/freetype/freetype-$FREETYPE.tar.xz"
fetch "fribidi-$FRIBIDI" xz 1de5e8073d035388b71d0b2d452b1da1f8caeea8a7702997b401fe1b6250727f \
	"https://github.com/fribidi/fribidi/releases/download/v$FRIBIDI/fribidi-$FRIBIDI.tar.xz"
fetch "harfbuzz-$HARFBUZZ" xz e2ec49090744383cdbe7df808c1cedaafba06a97be8dc4211fe546ba585f12cb \
	"https://github.com/harfbuzz/harfbuzz/releases/download/$HARFBUZZ/harfbuzz-$HARFBUZZ.tar.xz"
fetch "libass-$LIBASS" xz 2dca25c0e0c837ddf00b52011b3f82cac1e4ddd3ad018227806b0c2288864acc \
	"https://github.com/libass/libass/releases/download/$LIBASS/libass-$LIBASS.tar.xz"
fetch "whisper.cpp-$WHISPER" gz 7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445 \
	"https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v$WHISPER.tar.gz"

pkgconfig="$(command -v pkg-config)"
python3 -m venv "$tools"
"$tools/bin/pip" -q --disable-pip-version-check install --no-deps --only-binary=:all: --require-hashes -r "$here/engines.txt"
ln -s "$pkgconfig" "$tools/bin/pkg-config"

# Only the pinned tools and macOS itself, so nothing from Homebrew ends up in the programs.
export PATH="$tools/bin:/usr/bin:/bin:/usr/sbin:/sbin"
unset CPATH LIBRARY_PATH CPPFLAGS CXXFLAGS OBJCFLAGS SDKROOT PKG_CONFIG_PATH 2>/dev/null || true
export MACOSX_DEPLOYMENT_TARGET=13.3 PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
export CFLAGS="-O2 -arch arm64 -ffile-prefix-map=$work=." LDFLAGS="-arch arm64"
export CXXFLAGS="$CFLAGS"

whisper() {
	cmake -S "$src/whisper.cpp-$WHISPER" -B "$src/whisper" -G Ninja -DCMAKE_BUILD_TYPE=Release \
		-DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_IS_DEV=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF \
		-DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON -DGGML_OPENMP=OFF \
		-DGGML_NATIVE=OFF -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16 -DCMAKE_DISABLE_FIND_PACKAGE_Git=ON
	cmake --build "$src/whisper" --target whisper-cli -j "$jobs"
	cp "$src/whisper/bin/whisper-cli" "$out/"
}
library() { # folder, extra options
	name="$1"
	shift
	meson setup "$src/$name/build" "$src/$name" --prefix "$prefix" --libdir lib --default-library static \
		--buildtype release --wrap-mode nofallback "$@"
	ninja -C "$src/$name/build" -j "$jobs" install
}
whisper >"$work/whisper.log" 2>&1 &
job=$!
{
	library "freetype-$FREETYPE" -Dzlib=system -Dbzip2=disabled -Dpng=disabled -Dbrotli=disabled -Dharfbuzz=disabled
	library "fribidi-$FRIBIDI" -Ddocs=false -Dtests=false -Dbin=false
	library "harfbuzz-$HARFBUZZ" -Dfreetype=enabled -Dglib=disabled -Dgobject=disabled -Dcairo=disabled \
		-Dicu=disabled -Dtests=disabled -Ddocs=disabled -Dbenchmark=disabled -Dutilities=disabled -Dcoretext=disabled
	cd "$src/libass-$LIBASS"
	./configure --prefix="$prefix" --disable-shared --enable-static --disable-fontconfig --disable-asm \
		--disable-require-system-font-provider
	make -j "$jobs" install
	# No network, no capture devices and no playlists: a video may only ever read itself.
	cd "$src/ffmpeg-$FFMPEG"
	./configure --prefix=/opt/unuhi --pkg-config-flags=--static --arch=arm64 --target-os=darwin --cc=clang \
		--enable-version3 --disable-gpl --disable-nonfree --disable-autodetect --disable-debug --disable-doc \
		--disable-ffplay --enable-static --disable-shared --enable-zlib --enable-iconv \
		--enable-videotoolbox --enable-audiotoolbox \
		--enable-libass --enable-libfreetype --enable-libharfbuzz --enable-libfribidi \
		--disable-network --disable-devices --disable-protocols --enable-protocol=file,pipe \
		--disable-demuxer=concat,hls,dash,imf,image2,webm_dash_manifest,sdp,rtp,rtsp
	make -j "$jobs" ffmpeg ffprobe
} >"$work/ffmpeg.log" 2>&1
cp ffmpeg ffprobe "$out/"
wait "$job"
cd "$out"
strip ffmpeg ffprobe whisper-cli
mkdir licenses
cp "$src/ffmpeg-$FFMPEG/COPYING.LGPLv3" licenses/FFmpeg-LICENSE.txt
cp "$src/whisper.cpp-$WHISPER/LICENSE" licenses/whisper.cpp-LICENSE.txt
cp "$here/engines.sh" "$here/engines.txt" licenses/
{
	echo "FFmpeg $FFMPEG, FreeType $FREETYPE, FriBidi $FRIBIDI, HarfBuzz $HARFBUZZ, libass $LIBASS, whisper.cpp $WHISPER"
	echo "Built for Unuhi from the official source releases by engines.sh with $(clang --version | head -1)"
	./ffmpeg -hide_banner -buildconf | tr -d '\t'
} >licenses/BUILD-INFO.txt
shasum -a 256 ffmpeg ffprobe whisper-cli
