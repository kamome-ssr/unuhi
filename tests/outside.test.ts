import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  defaults,
  fill,
  fillAll,
  mark,
  matcher,
  pending,
  readReply,
  room,
  sheets,
  toEntry,
  validate,
  type Cue,
  type Project,
} from '../src/subtitles'
import { generate, readReplies, stems, writeSheets } from '../src/media'
import type { Job, Tools } from '../src/runtime'

const line = (i: number, en = 'Line number ' + i, ja = ''): Cue => ({
  start: i * 2000,
  end: i * 2000 + 1500,
  en,
  ja,
})
const many = (n: number) => Array.from({ length: n }, (_, i) => line(i))
const plain = { polite: false, terms: [] }
const rows = (sheet: string) => sheet.split('\n').filter((s) => /^\[\d/.test(s))
const answer = (sheet: string) =>
  rows(sheet)
    .map((s) => s.replace(/\].*\| (.*)$/, '] 訳 $1'))
    .join('\n') + '\n[end]\n'

test('訳のない英語だけを件数ごとに分け、時間と文字数の目安を付ける', () => {
  const cues = [line(0, 'Hello\n there'), line(1, 'Done', '済み'), line(2, ''), line(3)]
  const [one] = sheets('k', cues, plain)
  assert.deepEqual(rows(one), [
    `[1-${mark('k', 'Hello there')}] 00:00 1.5秒 13字 | Hello there`,
    `[4-${mark('k', 'Line number 3')}] 00:06 1.5秒 13字 | Line number 3`,
  ])
  assert.match(one, /全部で2行/)
  assert.deepEqual(
    sheets('k', many(301), plain).map((s) => rows(s).length),
    [150, 150, 1],
  )
  assert.deepEqual(sheets('k', [line(0, 'a', 'あ')], plain), [])
  assert.deepEqual(
    [100, 2000, 60000].map((ms) => room({ start: 0, end: ms, en: '', ja: '' })),
    [8, 18, 48],
  )
})
test('口調と、その回に出てくる用語だけを指示に入れる', () => {
  const terms = [
    { en: 'ship', ja: 'リリースする' },
    { en: 'cloud', ja: 'クラウド' },
  ]
  const [a, b] = sheets('k', [line(0, 'We ship it'), line(1, 'The cloud')], { polite: true, terms }, 1)
  assert.match(a, /です・ます/)
  assert.match(a, /ship → リリースする/)
  assert.doesNotMatch(a, /クラウド/)
  assert.match(b, /cloud → クラウド/)
  assert.doesNotMatch(sheets('k', many(1), plain)[0], /です・ます|用語/)
})
test('空欄にだけ入れ、英語・時間・位置と既存の訳は変えない', () => {
  const cues = many(4)
  cues[0].position = { x: 10, y: 20 }
  const [text] = sheets('k', cues, plain)
  cues[1].ja = '手直し済み'
  const r = fill('k', cues, answer(text))
  assert.deepEqual([r.filled, r.kept, r.unknown, r.left, r.cut], [3, 1, 0, 0, false])
  assert.equal(r.cues[1].ja, '手直し済み')
  assert.deepEqual(
    r.cues.map(({ ja, ...c }) => c),
    cues.map(({ ja, ...c }) => c),
  )
  assert.equal(cues[0].ja, '')
})
test('前置き・囲み・箇条書き・全角かっこ・改行の消えた返答を読む', () => {
  const cues = many(3),
    m = cues.map((c) => mark('k', c.en))
  const forms = [
    `はい、訳しました。\n\n\`\`\`\n[1-${m[0]}] 一\n[2-${m[1]}] 二\n[3-${m[2]}] 三\n[end]\n\`\`\`\n以上です。`,
    `- [1-${m[0]}] 一\r\n- **[2-${m[1]}]** 二\r\n・［3-${m[2].toUpperCase()}］：三\r\n[END]`,
    `[0-000] これは例です。[1-${m[0]}] 一 [2-${m[1]}] 二 [3-${m[2]}] 三 [end]`,
    `[1-${m[0]}] 一\n\n[2-${m[1]}] 二\n\n[3-${m[2]}] 三\n\n[end]`,
    `[1-${m[0]}] 00:00 1.5秒 13字 | 一\n[2-${m[1]}] 二\n[3-${m[2]}] 三\n[end]`,
    `[1-${m[0]}] 誤\n[1-${m[0]}] 一\n[2-${m[1]}] 二\n[3-${m[2]}] 三\n[end]`,
  ]
  for (const f of forms) {
    const r = fill('k', cues, f)
    assert.deepEqual([r.cues.map((c) => c.ja), r.joined], [['一', '二', '三'], 0], f)
  }
})
test('複数行に割れた訳はつなぎ、離れた文は入れない', () => {
  for (const gap of ['\n', '\n\n']) {
    const r = readReply(`[1-aaa] 前半\n後半${gap}[2-bbb] 次\n\n補足です。\n[3-ccc] 三\n[end]\nどうぞ`)
    assert.deepEqual([r.rows.map((x) => x.ja), r.joined], [['前半 後半', '次', '三'], 1])
  }
})
test('途中で切れた返答は最後の1行を残し、続きから全件を埋められる', () => {
  let cues = many(5)
  const cut = answer(sheets('k', cues, plain)[0])
    .split('\n')
    .slice(0, 3)
    .join('\n')
  const r = fill('k', cues, cut)
  assert.deepEqual([r.filled, r.left, r.cut], [2, 3, true])
  cues = many(1200)
  assert.equal(sheets('k', cues, plain).length, 8)
  for (let n = 0; n < 8; n++) cues = fill('k', cues, answer(sheets('k', cues, plain)[0])).cues
  assert.ok(cues.every((c, i) => c.ja === '訳 ' + c.en && c.start === i * 2000))
  // A single row is a complete answer even when the closing mark was forgotten.
  assert.equal(fill('k', many(1), `[1-${mark('k', 'Line number 0')}] 一`).filled, 1)
})
test('書き出し後の編集で番号がずれても、同じ英語の行にだけ入る', () => {
  const cues = many(5),
    text = answer(sheets('k', cues, plain)[0])
  const later = [line(0, 'New'), ...cues.map((c, i) => ({ ...line(i + 1, c.en) }))]
  later[2].en = 'Fixed'
  const r = fill('k', later, text)
  assert.deepEqual([r.unknown, r.left], [1, 2])
  assert.deepEqual(
    r.cues.map((c) => c.ja),
    ['', '訳 Line number 0', '', '訳 Line number 2', '訳 Line number 3', '訳 Line number 4'],
  )
  const same = [line(0, 'Yeah.'), line(1, 'Yeah.')],
    k = mark('k', 'Yeah.')
  assert.deepEqual(
    fill('k', same, `[1-${k}] はい\n[2-${k}] うん\n[end]`).cues.map((c) => c.ja),
    ['はい', 'うん'],
  )
})
test('別の動画・番号のない文章・翻訳用の文章そのものは断る', () => {
  const cues = many(20),
    [sheet] = sheets('k', cues, plain)
  assert.throws(() => fill('k', cues, answer(sheets('other', cues, plain)[0])), /合いません/)
  assert.throws(() => fill('k', cues, 'こんにちは'), /取り込める行がありません/)
  assert.throws(() => fill('k', cues, sheet), /翻訳用の文章です/)
  // The whole chat, with an answer that stopped early: English must never land in the Japanese.
  const r = fill('k', cues, sheet + '\n' + answer(sheet).split('\n').slice(0, 6).join('\n'))
  assert.equal(r.filled, 5)
  assert.ok(r.cues.every((c) => !c.ja || c.ja === '訳 ' + c.en))
})
test('長すぎる訳は切り、保存できる形にする', () => {
  const r = fill('k', many(1), `[1-${mark('k', 'Line number 0')}] ` + 'あ'.repeat(5000))
  validate({ cues: r.cues, style: defaults() }, 10000)
})
test('複数の返答を1本にまとめ、どの動画の訳かを中身で見分ける', () => {
  const cues = many(200),
    [a, b] = sheets('k', cues, plain)
  const files = [a, answer(a), answer(b), 'メモ'].map((text, i) => ({ name: i + '.txt', text }))
  const r = fillAll('k', cues, files)
  assert.deepEqual([r.filled, r.left, r.lost], [200, 0, ['3.txt']])
  assert.throws(() => fillAll('k', cues, files.slice(0, 1)), /翻訳用の文章です/)
  const match = matcher([
    { key: 'other', cues },
    { key: 'k', cues },
  ])
  assert.deepEqual([match(answer(b)), match('メモ'), match('[1-zzz] あ')], ['k', '', ''])
})
const project = (more: Partial<Project>): Project => ({
  key: 'k',
  file: '/v/a.mp4',
  name: 'a.mp4',
  width: 1920,
  height: 1080,
  duration: 100000,
  audio: true,
  phase: 'done',
  until: 0,
  updated: 0,
  asr: 'small',
  style: defaults(),
  cues: many(3),
  ...more,
})
test('文字起こしだけで止めると、翻訳を動かさず「翻訳待ち」になる', async () => {
  const p = project({ phase: 'translate' }),
    job: Job = { signal: new AbortController().signal, progress: () => {} }
  let saves = 0
  await generate({} as Tools, p, job, async () => void saves++, plain as any, false)
  const e = toEntry(p, 'v', 0)
  assert.deepEqual([p.phase, saves, e.state, e.bare, pending(e)], ['done', 1, 'heard', 3, false])
  assert.equal(toEntry(project({ cues: [line(0, '', '手入力')] }), 'v', 0).state, 'ready')
})
test('翻訳用のファイルと返答を、同じ名前の動画でも混ぜずに読み書きする', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'koto-outside-'))
  try {
    for (const s of stems(['a.mp4', 'a.mov', 'a_2.mp4'])) await writeSheets(dir, s, ['x', 'y'])
    assert.equal((await readdir(dir)).length, 6)
    await mkdir(join(dir, 'sub'))
    for (const f of ['.hidden.txt', 'b.md', 'c.pdf', 'sub/d.txt']) await writeFile(join(dir, f), 'z')
    const list = await readReplies([dir, join(dir, 'b.md')])
    assert.equal(list.length, 7)
    assert.ok(list.some((f) => f.name === 'b.md') && !list.some((f) => /hidden|pdf|d\.txt/.test(f.name)))
    await assert.rejects(readReplies([join(dir, 'sub', 'none')]))
    await writeFile(join(dir, 'big.txt'), 'x'.repeat(4000001))
    await assert.rejects(readReplies([dir]), /大きすぎ/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
