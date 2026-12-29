// Downloads what the public gets right now and compares it with the hash kept in this repository.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { unpack } from '../../scripts/publish.mjs'
import { app, attempt, drop, follows, infoOf, ruleOf, run, sha, temp } from './kit.mjs'

const repo = JSON.parse(readFileSync('package.json', 'utf8')).updates,
  known = JSON.parse(readFileSync('checksums.json', 'utf8')),
  site = 'https://github.com/' + repo + '/releases',
  dir = temp('live')
after(() => drop(dir))
const get = async (url) => {
  const r = await fetch(url)
  assert.equal(r.status, 200, url)
  return Buffer.from(await r.arrayBuffer())
}
let live, version

test('更新の案内が、記録したとおりのファイルを指している', async () => {
  const list = JSON.parse(await get(site + '/latest/download/releases.json'))
  version = list.currentRelease
  assert.ok(known[version], version + ' は checksums.json にありません')
  assert.equal(list.releases.length, 1)
  const { updateTo } = list.releases[0]
  assert.equal(updateTo.url, `${site}/download/v${version}/Unuhi-${version}-mac-arm64.zip`)
  assert.deepEqual([updateTo.version, updateTo.sha256], [version, known[version]])
})
test('公開中の ZIP が、公証を受けたものと同じ', async () => {
  const data = await get(`${site}/download/v${version}/Unuhi-${version}-mac-arm64.zip`)
  assert.equal(sha(data), known[version])
  writeFileSync(join(dir, 'live.zip'), data)
  mkdirSync(join(dir, 'out'))
  live = unpack(join(dir, 'live.zip'), join(dir, 'out'))
  assert.equal(infoOf(live).CFBundleShortVersionString, version)
})
test('macOS が、公証済みで改変のないアプリと判定する', () => {
  run('codesign', ['--verify', '--deep', '--strict', live])
  run('xcrun', ['stapler', 'validate', live])
  const gate = attempt('spctl', ['--assess', '--type', 'execute', '-vv', live])
  assert.ok(gate.ok && gate.text.includes('source=Notarized Developer ID'), gate.text)
})
test('公開した版のファイルが、ほかの版も含めて記録と同じ', async () => {
  for (const [v, hash] of Object.entries(known)) {
    const r = await fetch(`https://api.github.com/repos/${repo}/releases/tags/v${v}`, {
      headers: process.env.GITHUB_TOKEN ? { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN } : {},
    })
    if (r.status === 404 && v !== version) continue // Recorded, but not public yet.
    assert.equal(r.status, 200, v)
    const page = await r.json()
    assert.equal(page.immutable, true, v + ' のファイルが差し替えできる状態です')
    const zip = page.assets.find((a) => a.name.endsWith('.zip'))
    assert.equal(zip?.digest, 'sha256:' + hash, v)
  }
})
test('手元の新しい版を、公開中の版が更新として受け入れる', { skip: !existsSync(app) }, () => {
  const r = follows(app, ruleOf(live))
  assert.ok(r.ok, r.text)
})
