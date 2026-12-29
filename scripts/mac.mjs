// Run with Node 24. Pinned archives, checked before extraction. No native build step.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  rmSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  cpSync,
  readdirSync,
  chmodSync,
  openSync,
  readSync,
  closeSync,
} from 'node:fs'
import { resolve, join } from 'node:path'
import { FuseV1Options, FuseVersion, flipFuses } from '@electron/fuses'
import { packager } from '@electron/packager'
import png2icons from 'png2icons'
import sharp from 'sharp'
import plist from 'plist'
import { assets, check, feed, manifest, page, record, zipName } from './publish.mjs'
const cache = resolve('.build/cache'),
  stage = resolve('.build/app'),
  bin = resolve('engines')
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' })
const dir = (p) => mkdirSync(p, { recursive: true })
const reset = (p) => {
  rmSync(p, { recursive: true, force: true })
  dir(p)
}
const copy = (a, b) => copyFileSync(a, b)
const file = (a, b, v) => {
  copy(join(a, v), join(b, v))
  chmodSync(join(b, v), 0o755)
}
const args = process.argv.slice(2)
for (const a of args) if (!['--sign', '--notarize'].includes(a)) throw Error('不明な引数: ' + a)
const notarize = args.includes('--notarize')
// Builds a copy that updates from a local folder. It can never be notarized or published.
const trial = process.env.KOTO_UPDATE_TEST
if (trial && (notarize || !args.includes('--sign') || !trial.startsWith('/')))
  throw Error('KOTO_UPDATE_TEST は絶対パスにして、--sign だけと使ってください')
const identity = notarize || args.includes('--sign') ? findIdentity() : null
if (notarize) for (const t of ['notarytool', 'stapler']) execFileSync('xcrun', ['--find', t])
dir(cache)
reset(stage)
reset(bin)
async function get(n, url, digest) {
  const f = join(cache, n)
  if (!existsSync(f)) run('curl', ['-fLSs', '--retry', '3', '--output', f, url])
  if (createHash('sha256').update(readFileSync(f)).digest('hex') !== digest) {
    rmSync(f)
    throw Error('Checksum mismatch ' + n)
  }
  return f
}
// The official build. ffmpeg and whisper-cli are compiled here instead, by engines.sh.
const ll = await get(
  'llama-b12892.tar.gz',
  'https://github.com/ggml-org/llama.cpp/releases/download/b12892/llama-b12892-bin-macos-arm64.tar.gz',
  '63150deeaadf8f185c0d341cc461b4c87cab6093afdc17b4ee7963724cdd6f8a',
)
const el = 'electron-v45.8.2-darwin-arm64.zip'
await get(
  el,
  'https://github.com/electron/electron/releases/download/v45.8.2/' + el,
  '4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e',
)
function extract(n, path) {
  const target = join(cache, n)
  reset(target)
  run('tar', ['-xzf', path, '--strip-components=1', '-C', target])
  return target
}
const L = extract('llama', ll),
  F = resolve('.build/engines/out')
// A release never reuses programs from an earlier run.
const recipe = ['engines.sh', 'engines.txt'].every((f) => {
  const used = join(F, 'licenses', f)
  return existsSync(used) && readFileSync(used).equals(readFileSync(join('scripts', f)))
})
if (notarize || !recipe) {
  console.log('公式のソースから FFmpeg と whisper.cpp をビルドします。数分かかります。')
  run('scripts/engines.sh', [])
}
file(F, bin, 'ffmpeg')
file(F, bin, 'ffprobe')
file(F, bin, 'whisper-cli')
dir(join(bin, 'llama'))
for (const f of readdirSync(L))
  if (/^(?:llama-server|lib[\w-]+\.1\.dylib|libllama-server-impl\.dylib)$/.test(f))
    file(L, join(bin, 'llama'), f)
const icon = resolve('.build/Unuhi.icns')
const png = await sharp('assets/mark.svg', { density: 256 })
  .resize(844, 844)
  .extend({ top: 90, bottom: 90, left: 90, right: 90, background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toBuffer()
writeFileSync(icon, png2icons.createICNS(png, png2icons.BICUBIC, 0))
for (const f of ['dist', 'web', 'assets', 'licenses']) cpSync(f, join(stage, f), { recursive: true })
const legal = join(stage, 'licenses')
copy('LICENSE', join(legal, 'Unuhi-LICENSE.txt'))
for (const f of readdirSync(join(F, 'licenses'))) copy(join(F, 'licenses', f), join(legal, f))
copy(join(L, 'LICENSE'), join(legal, 'llama.cpp-LICENSE.txt'))
const { name, version, productName, main, description } = JSON.parse(readFileSync('package.json', 'utf8'))
// Squirrel compares versions as text, so only plain X.Y.Z numbers are safe.
if (!/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version)) throw Error('版番号は 1.2.3 の形にしてください')
const source = trial ? `file://${trial}/releases.json` : identity ? feed : ''
writeFileSync(
  join(stage, 'package.json'),
  JSON.stringify({ name, productName, version, main, description, feed: source, page }),
)
const [out] = await packager({
  dir: stage,
  name: 'Unuhi',
  appBundleId: 'studio.unuhi.subtitles',
  appCategoryType: 'public.app-category.video',
  platform: 'darwin',
  arch: 'arm64',
  electronVersion: '45.8.2',
  electronZipDir: cache,
  icon,
  out: resolve('release'),
  overwrite: true,
  prune: false,
  asar: false,
  extendInfo: {
    LSMinimumSystemVersion: '13.3',
    CFBundleDevelopmentRegion: 'ja',
    ElectronSquirrelPreventDowngrades: true,
  },
})
const bundle = join(out, 'Unuhi.app'),
  info = join(bundle, 'Contents/Info.plist')
cpSync(bin, join(bundle, 'Contents/Resources/engines'), { recursive: true })
const texts = join(bundle, 'Contents/Resources/app/licenses')
for (const n of ['LICENSE', 'LICENSES.chromium.html'])
  copy(join(out, n), join(texts, n === 'LICENSE' ? 'Electron-LICENSE.txt' : n))
const data = plist.parse(readFileSync(info, 'utf8'))
for (const key of Object.keys(data))
  if (key === 'ElectronAsarIntegrity' || key === 'NSAppTransportSecurity' || key.endsWith('UsageDescription'))
    delete data[key]
writeFileSync(info, plist.build(data))
// Other programs must not be able to run their own code under this app's name and permissions.
// A new Electron version that adds a switch fails here until someone decides on it.
await flipFuses(join(bundle, 'Contents/MacOS/Unuhi'), {
  version: FuseVersion.V1,
  strictlyRequireAllFuses: true,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: false,
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: true,
  [FuseV1Options.WasmTrapHandlers]: true,
})
if (process.platform === 'darwin') {
  const entitlements = resolve('scripts/entitlements.mac.plist')
  for (const p of signingTargets(bundle))
    run(
      'codesign',
      identity
        ? [
            '--force',
            '--sign',
            identity.hash,
            '--timestamp',
            '--options',
            'runtime',
            ...(p.endsWith('.app') ? ['--entitlements', entitlements] : []),
            p,
          ]
        : ['--force', '--sign', '-', p],
    )
  run('codesign', ['--verify', '--deep', '--strict', bundle])
  if (identity) run(process.execPath, ['scripts/check-bundle.mjs', bundle, identity.team])
} else {
  run(process.env.RCODESIGN || 'rcodesign', ['sign', bundle])
}
if (existsSync('GUIDE.txt')) copy('GUIDE.txt', join(out, 'はじめに.txt'))
console.log(bundle)
if (trial) pack(bundle, trial, 'file://' + trial)
if (notarize) await release(bundle)

// The app sits at the top of the ZIP. Squirrel.Mac cleans up wrongly when it is in a folder.
function pack(app, target, base) {
  const zip = join(target, zipName())
  rmSync(zip, { force: true })
  run('ditto', ['-c', '-k', '--keepParent', app, zip])
  writeFileSync(join(target, 'releases.json'), JSON.stringify(manifest(zip, base), null, 2))
  return zip
}

// Exactly one Developer ID must match. Never fall back to an ad-hoc signature here.
function findIdentity() {
  if (process.platform !== 'darwin') throw Error('--sign と --notarize は macOS 専用です')
  const text = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' })
  const found = new Map()
  for (const m of text.matchAll(
    /^\s*\d+\) ([0-9A-F]{40}) "(Developer ID Application: .*\(([A-Z0-9]{10})\))"$/gm,
  ))
    found.set(m[1], { hash: m[1], name: m[2], team: m[3] })
  const want = process.env.KOTO_SIGN_IDENTITY
  const list = [...found.values()].filter(
    (i) => !want || i.hash === want.toUpperCase() || i.name.includes(want),
  )
  if (!list.length) throw Error('有効な Developer ID Application 証明書が見つかりません')
  if (list.length > 1)
    throw Error(
      '証明書が複数あります。KOTO_SIGN_IDENTITY にハッシュを指定してください\n' +
        list.map((i) => i.hash + ' ' + i.name).join('\n'),
    )
  return list[0]
}
function isMachO(f) {
  const b = Buffer.alloc(4),
    fd = openSync(f, 'r')
  readSync(fd, b, 0, 4, 0)
  closeSync(fd)
  return b.readUInt32LE(0) === 0xfeedfacf
}
// Main executables are signed together with the bundle that contains them.
function isBundleMain(p) {
  return /([^/]+)\.app\/Contents\/MacOS\/\1$/.test(p) || /([^/]+)\.framework\/Versions\/[^/]+\/\1$/.test(p)
}
// Inside out: loose Mach-O files, nested bundles (deepest first), then the app.
function signingTargets(app) {
  const loose = [],
    nested = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        walk(p)
        if (/\.(app|framework)$/.test(e.name)) nested.push(p)
      } else if (e.isFile() && isMachO(p) && !isBundleMain(p)) loose.push(p)
    }
  }
  walk(join(app, 'Contents'))
  return [...loose, ...nested, app]
}
async function release(app) {
  const work = resolve('.build/notarize'),
    upload = join(work, 'upload.zip'),
    log = join(work, 'log.json')
  const profile = process.env.KOTO_NOTARY_PROFILE || 'kotonoha-notary'
  const auth = ['--keychain-profile', profile]
  reset(work)
  run('ditto', ['-c', '-k', '--keepParent', app, upload])
  console.log('Apple に提出して公証の結果を待ちます。数分以上かかることがあります。')
  const sent = spawnSync(
    'xcrun',
    ['notarytool', 'submit', upload, ...auth, '--wait', '--output-format', 'json'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  )
  let result = {}
  try {
    result = JSON.parse(sent.stdout)
  } catch {}
  if (result.id) spawnSync('xcrun', ['notarytool', 'log', result.id, ...auth, log], { stdio: 'inherit' })
  if (sent.status !== 0 || result.status !== 'Accepted') {
    if (existsSync(log)) console.error(readFileSync(log, 'utf8'))
    throw Error('公証に失敗しました: ' + (result.status || sent.stdout || sent.error))
  }
  // The ticket can take a moment to become available after acceptance.
  for (let i = 1; spawnSync('xcrun', ['stapler', 'staple', app], { stdio: 'inherit' }).status !== 0; i++) {
    if (i === 5) throw Error('公証チケットを添付できませんでした')
    await new Promise((r) => setTimeout(r, 15000))
  }
  // Nothing reaches release/ unless the copy that users will unpack passes every check.
  const zip = pack(app, work, assets)
  check(zip, join(work, 'releases.json'))
  for (const f of [zipName(), 'releases.json']) copy(join(work, f), resolve('release', f))
  record(zip)
  console.log(resolve('release', zipName()))
}
