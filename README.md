<p align="center"><img src="assets/mark.svg" alt="" width="112"></p>

# Unuhi

英語の動画に日本語字幕を付ける macOS アプリです。Unuhi（ウヌヒ）はハワイ語で「引き出す・翻訳する」という意味です。

![編集画面](docs/screenshot.png)

- 文字起こしと翻訳は Mac の中で行います。動画・音声・字幕を外部に送信しません。
- 字幕の文・時刻・位置・見た目を編集し、字幕付き MP4、SRT、ASS で書き出せます。
- 複数の動画をまとめて処理できます。単語帳と口調も指定できます。
- ChatGPT などの外部の AI に渡す文章を書き出し、返ってきた訳を取り込むこともできます。

## 使い始める

Apple Silicon（M1 以降）の Mac と macOS 13.3 以降が必要です。Intel Mac では動きません。

1. [Releases](https://github.com/kamome-ssr/unuhi/releases/latest) から `Unuhi-<version>-mac-arm64.zip` を入手して展開します。
2. Unuhi.app を「アプリケーション」フォルダに移して開きます。
3. 初めて字幕を作るときに、モデルをダウンロードします（標準の構成で約1.5 GB）。

画面の写真付きの手順は [かんたんガイド（PDF）](docs/unuhi-guide.pdf) に、詳しい使い方は [GUIDE.txt](GUIDE.txt) にあります。新しい版は、アプリの中から更新できます。

自動の文字起こしと翻訳には誤りが含まれます。公開する前に、英語と照らし合わせて確認してください。

## 開発環境

Node.js 24、npm、curl、tar を使います。実行用のモデルはリポジトリに含まれません。初回の処理時に、指定のファイルを必要な分だけ取得します。

```sh
npm ci
npm run typecheck
npm test
npm run mac
```

macOS 上では最後のコマンドが、FFmpeg と whisper.cpp を公式のソースからビルドし、llama.cpp と Electron の公式の配布物を取得します。どれも SHA-256 で照合します。初回は数分かかり、Xcode のコマンドラインツール、python3、pkg-config が必要です。そのあと release/Unuhi-darwin-arm64/Unuhi.app を作成します。`npm run mac` は手元での確認用で、アドホック署名を使います。macOS の codesign が必要です。ビルド後は npm start でも開発用に起動できます。

Linux で試用バンドルを作成する場合は rcodesign 0.29.0 を使い、実行ファイルの場所を RCODESIGN に設定してください。scripts/check-bundle.mjs は、アプリ付属ファイル、リンク、Mach-O のアーキテクチャ、コードページとリソースのハッシュを確認します。2つ目の引数にチームIDを渡すと、すべての Mach-O について、アドホック署名でないこと、Hardened Runtime、チームIDの一致も確認します。証明書チェーンや公証を判定する機能はありません。

```sh
node scripts/check-bundle.mjs
```

## 配布の前に

`npm run mac` の出力はアドホック署名の試用版です。配布には次のコマンドを使います。

```sh
npm run mac:sign     # Developer ID 署名と Hardened Runtime。Apple への提出なし
npm run mac:release  # 署名、公証、ステープル、検証、配布用 ZIP の作成
```

`mac:release` はアプリを Apple に送信します。すべての検証に通った場合だけ release/Unuhi-<version>-mac-arm64.zip と release/releases.json を作成します。公証のログは .build/notarize/log.json に残ります。

キーチェーンに Developer ID Application 証明書が必要です。複数ある場合は KOTO_SIGN_IDENTITY にハッシュまたは名前の一部を指定します。公証には `xcrun notarytool store-credentials` で保存したプロファイルを使います。既定の名前は kotonoha-notary で、KOTO_NOTARY_PROFILE で変更できます。

## 新しい版を公開する

このリポジトリ（package.json の updates）の Releases に置きます。先に、その版のソースコードを main に push しておきます。

1. `npm version patch --no-git-tag-version` で版を上げます。1.2.3 の形だけを使い、公開した番号は使い回しません。
2. 型検査とテスト、`npm run mac:sign` と `npm run test:update` のあと、`npm run mac:release` で公証済みの ZIP と releases.json を作ります。ZIP のハッシュは checksums.json に記録されます。
3. checksums.json をコミットして main に push し、`npm run mac:draft` で下書きに上げます。まだ誰にも見えません。変更点は GitHub の画面で書きます。
4. `npm run mac:publish` で公開します。使っている人のアプリは releases/latest/download/releases.json を見て更新します。最後に `npm run test:live` で、公開されたファイルを確かめます。

取り下げは `gh release edit v<version> -R <リポジトリ> --draft` です。更新済みの人は戻らないので、直した上の版を出します。
bundle id、チームID、リポジトリ名、アプリ名を変えると、配布済みのアプリに更新が届かなくなります。

公開せずに更新を試すには、`KOTO_UPDATE_TEST=<絶対パス> npm run mac:sign` を2つの版で実行します。そのフォルダを更新元にした試験版と、更新用の ZIP ができます。試験版は公証も公開もできません。ログは ~/Library/Caches/studio.unuhi.subtitles.ShipIt/ にあります。

## 混入を防ぐテスト

| コマンド | 確かめること |
| --- | --- |
| `npm test` | 通信先、ビルドに使う部品の出どころとハッシュ、画面の隔離、細工した動画と字幕、改ざんされたモデル |
| `npm run test:app` | 署名と権限、中身がソースコードと一致すること、同梱のプログラムが公式のものと一致すること、書き換えの検出。`mac:release`、`mac:draft`、`mac:publish` でも必ず実行します |
| `npm run test:update` | 本物の更新だけが入り、別の署名、書き換え、別のアプリ、案内と違うファイルが入らないこと。証明書が必要です |
| `npm run test:live` | 公開中の ZIP が checksums.json の記録と同じで、公証済みであること |

`npm test` と `npm run test:live` は GitHub Actions でも毎日実行します。証明書を持つ Mac そのものが乗っ取られた場合は、これらのテストでは防げません。

ダウンロードした ZIP は `shasum -a 256 <ZIP>` の結果を [checksums.json](checksums.json) と比べて確かめられます。

## 配布前に確認すること

開発に使った Apple Silicon の Mac では、文字起こし、翻訳、字幕付き MP4 の書き出し、ローカルでの更新を確認しています。別の Mac での動作、初回のファイルアクセス許可、ブラウザーから入手した ZIP の Gatekeeper 検証は未確認です。

## 構成

- src/main.ts は Electron のウィンドウ、ネイティブのファイル選択、処理の中断、進捗、JSON への自動保存を担当します。
- まとめて作成・書き出しは src/main.ts の runAll が1本ずつ直列に実行します。待ち行列は保存せず、開始時に各動画の状態から対象を決めます。処理中の動画の集合（batch）に入っていない動画だけ編集できます。
- 外部のAIでの翻訳は src/subtitles.ts の sheets が渡す文章を作り、fill が返答を空欄に入れます。各行の記号（mark）は動画のキーと英語から作り、行のずれ、書き出し後の英語の変更、別の動画の返答を見分けます。アプリから外部のAIへの通信はありません。
- src/preload.ts が UI に公開する API を限定します。レンダラーでは Node.js を無効にしています。
- src/runtime.ts はモデルの分割ダウンロード、検証、外部プロセスの管理を行います。翻訳時だけ llama-server を 127.0.0.1 の空きポートで起動します。認証用に毎回ランダムなキーを生成し、終了時にプロセスを停止します。
- src/media.ts は FFprobe、FFmpeg、whisper.cpp、翻訳処理を制御します。約3分ごとの区間で無音を判定し、16 kHz モノラル PCM を一時生成します。字幕の時刻を元動画の時間軸に戻しながら、処理済み区間を保存します。
- src/subtitles.ts は時刻、重複検証、SRT / ASS、プレビューと焼き込みに共通の文字組みを担当します。
- src/ui.ts と web/ が編集画面です。フレーム内の基準位置は百分率、各字幕の時刻はミリ秒の整数で保持します。
- scripts/engines.sh は FFmpeg と whisper.cpp をソースからビルドします。scripts/mac.mjs はアプリの組み立て、署名、公証、配布用 ZIP の作成を行います。scripts/publish.mjs は配布物の検証と公開を行います。各エンジンは独立した実行ファイルです。バンドル内の licenses にライセンスと FFmpeg の再ビルド手順があります。

## 開発用の差し替え

開発起動時に限り、KOTO_FFMPEG、KOTO_FFPROBE、KOTO_WHISPER、KOTO_LLAMA で各実行ファイルを、KOTO_MODELS でモデル保存先を変更できます。Linux での処理試験は libass と libx264 を有効にした FFmpeg を使用してください。配布用バンドルではこれらの環境変数を参照しません。

## 確認範囲

- 型検査と50件の自動テスト。字幕時刻、SRT往復、ASSの位置と特殊文字、縦長・横長、チャンク境界、無音、1,200件、ダウンロード再開、モデルの一覧と削除、単語帳と口調、フォルダの探索、まとめて処理の継続と停止、書き出し名の重複回避、外部のAIに渡す文章の作成と返答の照合を含みます。
- Linux 版の各エンジンと Electron で、英語のテスト音声から MP4・SRT・ASS までの出力を確認しました。60分の試験動画は 480×270、3 fps で、冒頭・3分付近・終了直前にのみ英語音声を含みます。1時間連続の会話や 4K の実時間性能は測っていません。
- 1,200件の字幕読み込み、末尾の検索、編集、結合、取り消し、位置の保存と復元、中断後の再開を操作確認しました。

自動翻訳は字幕ごとに行います。否定、数字、専門語、長い文が複数の字幕にまたがる箇所は特に校正が必要です。

## ライセンス

ソースコードは [MIT License](LICENSE) です。同梱する素材とソフトウェア、ダウンロードするモデルには、それぞれのライセンスが適用されます。一覧は [licenses/NOTICE.txt](licenses/NOTICE.txt) にあります。

「Unuhi」の名前とロゴ（assets/logo.svg、assets/mark.svg）は MIT License の対象外です。改変した版を配布するときは、別の名前とロゴを使ってください。
