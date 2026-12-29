// Publishes a notarized build to the GitHub Releases of the repository in package.json.
//   check    verifies the files in release/ without any network access
//   notes    shows the text of the release page
//   draft    uploads them as a draft that only the owner can see
//   publish  makes the draft public, which is what installed copies look at
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { deepStrictEqual, equal, ok } from 'node:assert/strict'
const { version, updates: repo } = JSON.parse(readFileSync('package.json', 'utf8'))
const site = 'https://github.com/' + repo,
  tag = 'v' + version,
  dir = resolve('release'),
  zip = join(dir, zipName()),
  list = join(dir, 'releases.json'),
  guide = resolve('docs/unuhi-guide.pdf'),
  files = [zip, list, resolve('GUIDE.txt'), guide]
export const page = site + '/releases/latest'
export const feed = page + '/download/releases.json'
export const assets = `${site}/releases/download/${tag}`
export function zipName() {
  return `Unuhi-${version}-mac-arm64.zip`
}
export const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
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
  // Loaded here so that npm run release can start, and reinstall it, when node_modules is broken.
  const plist = createRequire(import.meta.url)('plist')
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
export const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0
// The version that installed copies are offered now, or an empty string before the first release.
export function latest() {
  const all = JSON.parse(read('gh', ['release', 'list', '-R', repo, '--json', 'tagName,isLatest']))
  return all.find((r) => r.isLatest)?.tagName.slice(1) || ''
}
// Programs started from this folder. Rebuilding would break them, and they are not ours to stop.
// macOS may run a downloaded app from a temporary mount, so the mounts are followed back.
export function started(ps, mounts, root) {
  const places = ['release', 'engines', 'node_modules/electron'].map((d) => join(root, d) + '/')
  for (const [, from, to] of mounts.matchAll(/^(.+) on (\/.+\/AppTranslocation\/[0-9A-F-]+) \(/gm))
    if (places.some((p) => from.startsWith(p))) places.push(to + '/')
  return ps.split('\n').flatMap((line) => {
    const [, pid, path] = line.match(/^\s*(\d+)\s+(.+)$/) || []
    return path && places.some((p) => path.startsWith(p)) ? [{ pid: +pid, path }] : []
  })
}
export function calm() {
  // ps shows a program the way it was started, which can be a relative path. lsof has the real file.
  const open = spawnSync('lsof', ['-nPw', '-d', 'txt', '-F', 'pn'], { encoding: 'utf8', maxBuffer: 1 << 28 })
  let pid = ''
  const files = (open.stdout || '').split('\n').flatMap((l) => {
    if (l[0] === 'p') pid = l.slice(1)
    return l[0] === 'n' ? [pid + ' ' + l.slice(1)] : []
  })
  ok(files.length, '起動中のプログラムを調べられません')
  const all = [read('ps', ['-axww', '-o', 'pid=,comm=']), ...files].join('\n')
  const list = started(all, read('mount', []), resolve('.'))
  if (list.length)
    throw Error(
      `このフォルダのアプリが起動中です（PID ${list[0].pid}、${list[0].path}）。\n` +
        '作り直すと起動中のアプリが壊れるので中断しました。こちらからは止めません。終了してから、もう一度実行してください。',
    )
}
// CHANGELOG.md has one "## <version>" section per release and "## 次の版" for what comes next.
export const next = '次の版'
export function changes(name, text) {
  const part = text.split(/^## /m).find((s) => s.split('\n')[0].trim() === name)
  return part ? part.slice(part.indexOf('\n') + 1).trim() : ''
}
// Gives the waiting section its version number.
export function settle(text, v) {
  const waiting = changes(next, text)
  if (changes(v, text)) {
    if (waiting) throw Error(`CHANGELOG.md の「${next}」の項目を「## ${v}」の下へ移してください`)
    return text
  }
  if (!waiting) throw Error(`CHANGELOG.md の「## ${next}」に、使う人に向けた変更点を書いてください`)
  return text.replace(new RegExp(`^## ${next}[ \\t]*$`, 'm'), '## ' + v)
}
export function notes(v, hash, log, template) {
  const list = changes(v, log)
  if (!list) throw Error(`CHANGELOG.md に ${v} の変更点がありません`)
  if (!/^[0-9a-f]{64}$/.test(hash || '')) throw Error(`checksums.json に ${v} のハッシュがありません`)
  const values = { changes: list, zip: `Unuhi-${v}-mac-arm64.zip`, sha256: hash }
  return template.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in values)) throw Error(`scripts/notes.md の {{${k}}} は使えません`)
    return values[k]
  })
}
const text = () =>
  notes(
    version,
    JSON.parse(readFileSync('checksums.json', 'utf8'))[version],
    readFileSync('CHANGELOG.md', 'utf8'),
    readFileSync('scripts/notes.md', 'utf8'),
  )
function release() {
  const r = spawnSync('gh', ['release', 'view', tag, '-R', repo, '--json', 'isDraft,url,assets,body'], {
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
    deepStrictEqual(readdirSync(temp).sort(), files.map((f) => basename(f)).sort())
    for (const f of files) equal(sha(join(temp, basename(f))), sha(f), f)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
function draft() {
  check()
  recorded()
  const live = latest()
  if (live) ok(newer(version, live), `公開中の ${live} より大きい版にしてください`)
  mkdirSync('.build', { recursive: true })
  const page = `.build/notes-${version}.md`
  writeFileSync(page, text())
  const old = release()
  ok(!old || old.isDraft, tag + ' はすでに公開されています')
  const same =
    old?.assets.length === files.length &&
    files.every((f) => old.assets.some((a) => a.name === basename(f) && a.digest === 'sha256:' + sha(f)))
  if (same) run('gh', ['release', 'edit', tag, '-R', repo, '--notes-file', page])
  else {
    // Only a draft gets here, so nothing that anyone could have downloaded is removed.
    if (old) run('gh', ['release', 'delete', tag, '-R', repo, '--yes'])
    const args = ['release', 'create', tag, '-R', repo, '--draft', '--title', 'Unuhi ' + version]
    const labels = ['GUIDE.txt#はじめに（使い方）', guide + '#かんたんガイド（PDF）']
    run('gh', [...args, '--notes-file', page, zip, list, ...labels])
  }
  compare()
  console.log('下書きを作りました。まだ公開していません。\n' + release().url)
}
// The source code must pass on a clean machine that holds no signing key. The other job waits for
// a Mac at GitHub, which can take very long, and test:live does the same check here.
async function clean(head) {
  const gh = (...a) => JSON.parse(read('gh', [...a, '-R', repo]))
  for (let i = 0; i < 40; i++) {
    const [r] = gh('run', 'list', '--workflow', 'check.yml', '--commit', head, '--json', 'databaseId')
    const job =
      r && gh('run', 'view', String(r.databaseId), '--json', 'jobs').jobs.find((j) => j.name === 'source')
    if (job?.status === 'completed') {
      equal(job.conclusion, 'success', 'GitHub での検査に失敗しています: ' + site + '/actions')
      return
    }
    if (!i) console.log('GitHub での検査が終わるのを待ちます。')
    await new Promise((r) => setTimeout(r, 15000))
  }
  throw Error(
    'GitHub での検査が終わりません。しばらくしてから、もう一度実行してください: ' + site + '/actions',
  )
}
async function publish() {
  check()
  recorded()
  equal(read('git', ['status', '--porcelain']), '', '変更をコミットしてから公開してください')
  const pushed = read('git', ['ls-remote', site + '.git', 'refs/heads/main']).split(/\s/)[0]
  equal(pushed, read('git', ['rev-parse', 'HEAD']).trim(), 'main を push してから公開してください')
  await clean(pushed)
  const r = release()
  ok(r?.isDraft, tag + ' の下書きがありません')
  const plain = (s) => s.replace(/\r/g, '').trim()
  equal(
    plain(r.body),
    plain(text()),
    '下書きの文が CHANGELOG.md と違います。npm run release で作り直してください',
  )
  compare()
  const live = latest()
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
    run(process.execPath, ['--test', 'tests/release/live.test.mjs'])
  } catch (e) {
    console.error('公開後の確認に失敗しました。')
    if (live) console.error(`前の版に戻す場合: gh release edit v${live} -R ${repo} --latest`)
    throw e
  }
  console.log('公開しました ' + site + '/releases/tag/' + tag)
}
if (import.meta.main) {
  const job = { check, notes: () => console.log(text()), draft, publish }[process.argv[2]]
  if (!job) throw Error('check、notes、draft、publish のどれかを指定してください')
  await job()
}
