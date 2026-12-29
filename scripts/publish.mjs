// Publishes a notarized build to the GitHub Releases of the repository in package.json.
//   check    verifies the files in release/ without any network access
//   draft    uploads them as a draft that only the owner can see
//   publish  makes the draft public, which is what installed copies look at
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import plist from 'plist'
const { version, updates: repo } = JSON.parse(readFileSync('package.json', 'utf8'))
const site = 'https://github.com/' + repo,
  tag = 'v' + version,
  dir = resolve('release'),
  zip = join(dir, zipName()),
  list = join(dir, 'releases.json')
export const page = site + '/releases/latest'
export const feed = page + '/download/releases.json'
export const assets = `${site}/releases/download/${tag}`
export function zipName() {
  return `Unuhi-${version}-mac-arm64.zip`
}
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
// Squirrel.Mac compares currentRelease with the running version, then checks size and sha256.
export const manifest = (file, base) => ({
  currentRelease: version,
  releases: [
    {
      version,
      updateTo: {
        version,
        name: version,
        url: base + '/' + basename(file),
        sha256: sha(file),
        size: statSync(file).size,
      },
    },
  ],
})
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' })
// The hash of every released ZIP, kept in the source code. tests/release/live.test.mjs compares
// the public file with it, so a file that was swapped on GitHub is noticed.
export function record(file) {
  const known = JSON.parse(readFileSync('checksums.json', 'utf8'))
  writeFileSync('checksums.json', JSON.stringify({ ...known, [version]: sha(file) }, null, 2) + '\n')
}
function recorded() {
  equal(
    JSON.parse(readFileSync('checksums.json', 'utf8'))[version],
    sha(zip),
    'checksums.json と ZIP が違います',
  )
}
const read = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' })
// Extended attributes would be stored as "._" files. Finder leaves some of them behind when it
// unpacks the ZIP, which breaks the signature, so macOS refuses to open the app.
export function pack(app, file, level = 6) {
  const plain = ['--norsrc', '--noextattr', '--noqtn', '--noacl']
  run('ditto', ['-c', '-k', ...plain, '--zlibCompressionLevel', String(level), '--keepParent', app, file])
}
// Unpacks like a double click in Finder. ditto is more forgiving and hides broken archives.
export function unpack(file, folder) {
  const names = read('zipinfo', ['-1', file]).trim().split('\n')
  deepStrictEqual(
    names.filter((n) => !n.startsWith('Unuhi.app/') || /(^|\/)(\._|\.DS_Store|__MACOSX)/.test(n)),
    [],
    'ZIP に余分なファイルがあります',
  )
  const copy = join(folder, 'download.zip'),
    app = join(folder, 'Unuhi.app')
  copyFileSync(file, copy)
  const mark = '0083;' + Math.floor(Date.now() / 1000).toString(16) + ';Safari;'
  run('xattr', ['-w', 'com.apple.quarantine', mark, copy])
  execFileSync('open', ['-W', '-n', '-g', '-a', 'Archive Utility', copy], {
    stdio: 'inherit',
    timeout: 60000,
  })
  rmSync(copy, { force: true })
  deepStrictEqual(
    readdirSync(folder).filter((n) => n !== '.DS_Store'), // Made by Finder.
    ['Unuhi.app'],
  )
  return app
}
export function check(file = zip, json = list) {
  const temp = mkdtempSync(join(tmpdir(), 'unuhi-check-'))
  try {
    const app = unpack(file, temp),
      info = plist.parse(readFileSync(join(app, 'Contents/Info.plist'), 'utf8')),
      inside = JSON.parse(readFileSync(join(app, 'Contents/Resources/app/package.json'), 'utf8'))
    run('codesign', ['--verify', '--deep', '--strict', app])
    run('xcrun', ['stapler', 'validate', app])
    const gate = spawnSync('spctl', ['--assess', '--type', 'execute', '-vv', app], { encoding: 'utf8' })
    ok(
      gate.status === 0 && gate.stderr.includes('source=Notarized Developer ID'),
      'Gatekeeper の検証に失敗しました\n' + gate.stdout + gate.stderr,
    )
    const team = gate.stderr.match(/\(([A-Z0-9]{10})\)/)?.[1]
    ok(team, 'チームIDを確認できません')
    run(process.execPath, ['scripts/check-bundle.mjs', app, team])
    execFileSync(process.execPath, ['--test', 'tests/release/app.test.mjs'], {
      stdio: 'inherit',
      env: { ...process.env, UNUHI_APP: app },
    })
    equal(info.CFBundleIdentifier, 'studio.unuhi.subtitles')
    equal(info.CFBundleShortVersionString, version)
    deepStrictEqual([inside.version, inside.feed, inside.page], [version, feed, page])
    deepStrictEqual(JSON.parse(readFileSync(json, 'utf8')), manifest(file, assets))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  console.log('検証OK ' + basename(file))
}
const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0
function release() {
  const r = spawnSync('gh', ['release', 'view', tag, '-R', repo, '--json', 'isDraft,url,assets'], {
    encoding: 'utf8',
  })
  if (r.status === 0) return JSON.parse(r.stdout)
  if (r.stderr.includes('release not found')) return null
  throw Error(r.stderr)
}
// Downloads what was uploaded, so a broken upload never becomes public.
function compare() {
  const temp = mkdtempSync(join(tmpdir(), 'unuhi-upload-'))
  try {
    run('gh', ['release', 'download', tag, '-R', repo, '--dir', temp])
    deepStrictEqual(readdirSync(temp).sort(), ['GUIDE.txt', basename(zip), 'releases.json'].sort())
    for (const f of [zip, list, resolve('GUIDE.txt')]) equal(sha(join(temp, basename(f))), sha(f), f)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
function draft() {
  check()
  recorded()
  const live = JSON.parse(read('gh', ['release', 'list', '-R', repo, '--json', 'tagName,isLatest'])).find(
    (r) => r.isLatest,
  )
  if (live) ok(newer(version, live.tagName.slice(1)), `公開中の ${live.tagName} より大きい版にしてください`)
  ok(!release(), tag + ' はすでにあります')
  const args = ['release', 'create', tag, '-R', repo, '--draft', '--title', 'Unuhi ' + version]
  run('gh', [...args, '--notes', '変更点を書いてください。', zip, list, 'GUIDE.txt#はじめに（使い方）'])
  compare()
  console.log('下書きを作りました。まだ公開していません。\n' + release().url)
}
async function publish() {
  check()
  recorded()
  equal(read('git', ['status', '--porcelain']), '', '変更をコミットしてから公開してください')
  const pushed = read('git', ['ls-remote', site + '.git', 'refs/heads/main']).split(/\s/)[0]
  equal(pushed, read('git', ['rev-parse', 'HEAD']).trim(), 'main を push してから公開してください')
  const r = release()
  ok(r?.isDraft, tag + ' の下書きがありません')
  compare()
  const io = createInterface({ input: process.stdin, output: process.stdout })
  const typed = await io.question(`${repo} で公開します。続けるには ${version} と入力してください: `)
  io.close()
  if (typed.trim() !== version) throw Error('中止しました')
  run('gh', ['release', 'edit', tag, '-R', repo, '--draft=false', '--latest'])
  try {
    const got = await fetch(feed)
    deepStrictEqual(await got.json(), JSON.parse(readFileSync(list, 'utf8')))
    const head = await fetch(assets + '/' + basename(zip), { method: 'HEAD' })
    deepStrictEqual([head.status, +head.headers.get('content-length')], [200, statSync(zip).size])
  } catch (e) {
    console.error(`公開後の確認に失敗しました。取り下げる場合: gh release edit ${tag} -R ${repo} --draft`)
    throw e
  }
  console.log('公開しました ' + site + '/releases/tag/' + tag)
}
if (import.meta.main) {
  const job = { check, draft, publish }[process.argv[2]]
  if (!job) throw Error('check、draft、publish のどれかを指定してください')
  await job()
}
