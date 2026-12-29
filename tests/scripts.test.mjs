// The parts of the release that run without a certificate, a Mac or the network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { models } from '../scripts/guide.mjs'
import { changes, newer, notes, settle, started } from '../scripts/publish.mjs'
const read = (f) => readFileSync(f, 'utf8'),
  hash = 'a'.repeat(64),
  log = '# 変更点\n\n## 次の版\n\n- 新しい機能\n\n## 1.0.2\n\n- 直しました\n'
test('リリースノートに、変更点とハッシュが入る', () => {
  const template = read('scripts/notes.md'),
    page = notes('1.0.2', hash, log, template)
  for (const s of ['- 直しました', 'Unuhi-1.0.2-mac-arm64.zip', hash]) assert.ok(page.includes(s), s)
  assert.ok(!page.includes('{{') && !page.includes('新しい機能'))
  assert.throws(() => notes('1.0.3', hash, log, template), /変更点がありません/)
  assert.throws(() => notes('1.0.2', undefined, log, template), /ハッシュ/)
  assert.throws(() => notes('1.0.2', hash, log, '{{other}}'), /使えません/)
})
test('変更点を書き忘れると、版を上げる前に止まる', () => {
  assert.equal(changes('1.0.3', settle(log, '1.0.3')), '- 新しい機能')
  assert.throws(() => settle(log.replace('- 新しい機能', ''), '1.0.3'), /変更点を書いてください/)
  assert.throws(() => settle(log, '1.0.2'), /移してください/)
  const done = settle(log, '1.0.3')
  assert.equal(settle(done, '1.0.3'), done)
  assert.ok(newer('1.0.10', '1.0.9') && !newer('1.0.2', '1.0.2'))
})
test('今の版の変更点が CHANGELOG.md にある', () => {
  assert.ok(changes(JSON.parse(read('package.json')).version, read('CHANGELOG.md')))
})
test('このフォルダから起動したアプリだけを見つける', () => {
  const root = '/Users/me/unuhi',
    at = '/private/var/folders/x/T/AppTranslocation/',
    ps = [
      ` 10 ${root}/release/Unuhi-darwin-arm64/Unuhi.app/Contents/MacOS/Unuhi`,
      ` 11 ${at}AAAA-1/d/Unuhi.app/Contents/MacOS/Unuhi`,
      ` 12 ${at}BBBB-2/d/Unuhi.app/Contents/MacOS/Unuhi`,
      ' 13 /Applications/Unuhi.app/Contents/MacOS/Unuhi',
      ` 14 ${root}-old/release/Unuhi.app/Contents/MacOS/Unuhi`,
    ].join('\n'),
    mounts =
      `${root}/release/Unuhi-darwin-arm64/Unuhi.app on ${at}AAAA-1 (nullfs, local)\n` +
      `/Users/me/Downloads/Unuhi.app on ${at}BBBB-2 (nullfs, local)\n`
  assert.deepEqual(
    started(ps, mounts, root).map((p) => p.pid),
    [10, 11],
  )
})
test('説明に書いたモデルの大きさが、実際のものと同じ', () => {
  const specs = [...read('src/runtime.ts').matchAll(/file: '(.+)',\s+size: (\d+)/g)].map((m) => [m[1], +m[2]])
  assert.equal(specs.length, 3)
  const [small, ...best] = specs
  assert.deepEqual(models, Object.fromEntries(best))
  const total = (list) => `約${(list.reduce((n, [, size]) => n + size, 0) / 1e9).toFixed(2)} GB`
  const high = total(best),
    plain = total([small, best[1]])
  for (const f of ['README.md', 'GUIDE.txt', 'scripts/notes.md'])
    for (const s of [high, plain]) assert.ok(read(f).includes(s), f + ' に ' + s)
  assert.ok(read('guide/pages.cjs').includes(high))
})
