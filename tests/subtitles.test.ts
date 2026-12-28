import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  clock,
  defaults,
  layout,
  findCue,
  parseClock,
  mergeSrt,
  parseSrt,
  toAss,
  toSrt,
  validate,
  asrOpen,
  cleanPrefs,
  finder,
  unused,
  type Project,
} from '../src/subtitles'
import { chunkEnd, voicedRanges, align } from '../src/media'
import { makePrompt, model, specs, inventory, discard, kind, type Tools, type Job } from '../src/runtime'
import { createHash } from 'node:crypto'
const p: Project = {
  name: "テスト's,動画.mp4",
  key: 'x',
  file: 'demo',
  width: 1920,
  height: 1080,
  duration: 3610000,
  audio: true,
  phase: 'done',
  until: 0,
  updated: 0,
  asr: 'small',
  style: defaults(),
  cues: [
    { start: 0, end: 2250, en: 'First', ja: '１行目\n２行目' },
    { start: 3599970, end: 3602205, en: 'Second', ja: '１時間後', position: { x: 43, y: 12 } },
  ],
}
test('ミリ秒、1時間超、簡易入力', () => {
  for (const t of [0, 123, 999, 60000, 3599999, 3600000, 36900003]) assert.equal(parseClock(clock(t)), t)
  assert.equal(parseClock('1:02.3'), 62300)
  assert.equal(parseClock('84.5'), 84500)
  assert.ok(isNaN(parseClock('01:64:00')))
})
test('SRTの往復と改行・BOM・重複範囲の拒否', () => {
  const text = toSrt(p)
  assert.match(text, /00:59:59,970 --> 01:00:02,205/)
  assert.deepEqual(
    parseSrt('\uFEFF' + text, p.duration, 'ja').map((c) => c.ja),
    p.cues.map((c) => c.ja),
  )
  assert.deepEqual(
    parseSrt(toSrt(p, 'en'), p.duration, 'en').map((c) => c.en),
    p.cues.map((c) => c.en),
  )
  assert.throws(() => parseSrt(text.replace('00:59:59,970', '00:00:02,200'), p.duration, 'ja'))
})
test('字幕は開始時刻を含み、終了時刻を含まない', () => {
  assert.equal(findCue(p.cues, -1), -1)
  assert.equal(findCue(p.cues, 0), 0)
  assert.equal(findCue(p.cues, 2250), -1)
  assert.equal(findCue(p.cues, 3600000), 1)
  assert.equal(findCue([], 0), -1)
})
test('ASSに個別の位置・行間・色を反映して上書きタグを無効化', () => {
  const copy = structuredClone(p)
  copy.cues[1].ja = '{\\pos(0,0)}\\N字幕'
  copy.style.look = 'yellow'
  const text = toAss(copy)
  assert.equal(text.match(/Dialogue: /g)?.length, 3)
  assert.ok(text.includes('\\pos(825.60,129.60)'))
  assert.match(text, /&H0061E3FF/)
  assert.ok(!text.includes('\\pos(0,0)'))
  assert.ok(text.includes('0:59:59.97,1:00:02.21'))
})
test('縦長・横長で長文や端の字幕を画面に収める', () => {
  for (const [width, height] of [
    [720, 1280],
    [1080, 1080],
    [1920, 1080],
    [3840, 2160],
  ]) {
    for (const x of [0, 50, 100]) {
      const m = layout(
        { ...p.cues[0], ja: '長い日本語の字幕をテストします。'.repeat(6), position: { x, y: x } },
        p.style,
        { width, height },
      )
      assert.ok(m.x >= m.w / 2 && m.x + m.w / 2 <= width)
      assert.ok(m.y >= m.h / 2 && m.y + m.h / 2 <= height)
    }
  }
})
test('無音とチャンクの境界を処理', () => {
  const a = 'silence_end: 19.3 | silence_duration: 19.3\nsilence_end: 179.5 | silence_duration: 155.1'
  assert.deepEqual(voicedRanges(a, 179500), [[19130, 24570]])
  assert.deepEqual(voicedRanges('silence_end: 190 | silence_duration: 190', 180000), [])
  assert.deepEqual(voicedRanges('', 78000), [[0, 78000]])
  assert.equal(chunkEnd(a, 720000), 179440)
  assert.equal(chunkEnd('', 189000), 189000)
})
test('短い間を含む否定文とオフセット', () => {
  const pieces = ['Today,', 'we', 'will', 'not', 'cover', 'that.']
  const times = [0, 200, 450, 700, 2100, 2560, 3200]
  const result = align(
    [
      {
        text: pieces.join(' '),
        offsets: { from: 0, to: 3200 },
        tokens: pieces.map((s, i) => ({
          text: ' ' + s,
          offsets: { from: times[i], to: times[i + 1] - (i === 3 ? 1000 : 0) },
        })),
      },
    ],
    180000,
    3300,
  )
  assert.equal(result.length, 1)
  assert.ok(result[0].start >= 180000 && result[0].end <= 183300)
  assert.equal(result[0].en, pieces.join(' '))
})
test('1時間・1200件の字幕を変換', () => {
  const cues = Array.from({ length: 1200 }, (_, i) => ({
    start: i * 3000,
    end: i * 3000 + 2860,
    en: 'Hello',
    ja: 'こんにちは',
  }))
  const project = { ...p, duration: 3600000, cues }
  validate(project, project.duration)
  assert.equal(parseSrt(toSrt(project), project.duration, 'ja').length, 1200)
  assert.equal(findCue(cues, 3597999), 1199)
  assert.equal(toAss(project).split('Dialogue: ').length, 1201)
})
test('モデル取得を途中から再開し、保存前にチェックサムを確認', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unuhi-test-'))
  const actual = globalThis.fetch,
    original = specs.small
  const job: Job = { signal: new AbortController().signal, progress: () => {} }
  try {
    const bytes = Buffer.from('test model')
    specs.small = {
      ...original,
      file: 'dummy',
      size: bytes.length,
      sha: createHash('sha256').update(bytes).digest('hex'),
    }
    await writeFile(join(dir, 'dummy.part'), bytes.subarray(0, 4))
    let calls = 0
    globalThis.fetch = async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).get('range'), 'bytes=4-')
      return new Response(bytes.subarray(4), { status: 206, headers: { 'content-range': 'bytes 4-9/10' } })
    }
    const f = await model({ models: dir } as Tools, 'small', job)
    assert.deepEqual(await readFile(f), bytes)
    await model({ models: dir } as Tools, 'small', job)
    assert.equal(calls, 1)
    assert.deepEqual(await readdir(dir), ['dummy'])
  } finally {
    globalThis.fetch = actual
    specs.small = original
    await rm(dir, { recursive: true, force: true })
  }
})
test('モデルの一覧と、既知のファイルに限った削除', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unuhi-test-'))
  const original = specs.small,
    t = { models: dir } as Tools
  const first = () => {
    const m = inventory(t).items[0]
    return m.state + ' ' + m.disk
  }
  try {
    specs.small = { ...original, file: 'dummy', size: 10 }
    assert.ok(inventory(t).items.every((m) => m.state === 'none' && m.disk === 0))
    await writeFile(join(dir, 'dummy.part'), 'abcd')
    assert.equal(first(), 'partial 4')
    await writeFile(join(dir, 'dummy'), '0123456789')
    assert.equal(first(), 'ready 14')
    await writeFile(join(dir, 'dummy'), '012')
    assert.equal(first(), 'partial 7')
    const others = ['dummy.part.old', 'keep.gguf', specs.qwen.file].sort()
    for (const name of others) await writeFile(join(dir, name), 'x')
    discard(t, 'small')
    assert.deepEqual((await readdir(dir)).sort(), others)
    assert.equal(first(), 'none 0')
    discard(t, 'small')
    for (const bad of ['../dummy', 'dummy', 'toString', '__proto__', '', undefined, null, 0, ['asr']])
      assert.throws(() => kind(bad), /モデルが無効です/)
    assert.equal(kind('qwen'), 'qwen')
  } finally {
    specs.small = original
    await rm(dir, { recursive: true, force: true })
  }
})
test('削除したモデルは次に使うときに取得し直す', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unuhi-test-'))
  const actual = globalThis.fetch,
    original = specs.small,
    t = { models: dir } as Tools
  const job: Job = { signal: new AbortController().signal, progress: () => {} }
  try {
    const data = Buffer.from('test model')
    specs.small = {
      ...original,
      file: 'dummy',
      size: data.length,
      sha: createHash('sha256').update(data).digest('hex'),
    }
    let calls = 0
    globalThis.fetch = async () => {
      calls++
      return new Response(data)
    }
    await model(t, 'small', job)
    discard(t, 'small')
    assert.deepEqual(await readdir(dir), [])
    assert.deepEqual(await readFile(await model(t, 'small', job)), data)
    assert.equal(calls, 2)
    assert.equal(inventory(t).items[0].state, 'ready')
  } finally {
    globalThis.fetch = actual
    specs.small = original
    await rm(dir, { recursive: true, force: true })
  }
})
test('細かく区切られた認識結果（Dr. や 1997. だけの断片）を1つの字幕にまとめる', () => {
  const seg = (text: string, from: number, to: number) => ({ text, offsets: { from, to } })
  const result = align(
    [
      seg(' The lab was founded by', 0, 1500),
      seg(' Dr.', 1500, 1900),
      seg(' Nguyen in', 1900, 2700),
      seg(' 1997.', 2700, 3400),
      seg(' It is still open.', 3600, 5000),
    ],
    0,
    5200,
  )
  assert.deepEqual(
    result.map((c) => c.en),
    ['The lab was founded by Dr. Nguyen in 1997.', 'It is still open.'],
  )
  assert.ok(result[0].start === 0 && result[0].end <= result[1].start)
})
test('文字起こしモデルは、文字起こしが進む前だけ選べる', () => {
  const at = (phase: Project['phase'], until: number) => asrOpen({ phase, until })
  assert.ok(at('empty', 0) && at('listen', 0))
  assert.ok(!at('listen', 180000) && !at('translate', 0) && !at('done', 0))
})
test('文字起こしモデルは2種類で、取得済みの small.en のファイル名を変えない', () => {
  assert.equal(specs.small.file, 'ggml-small.en-q5_1.bin')
  assert.equal(specs.turbo.file, 'ggml-large-v3-turbo-q5_0.bin')
  assert.deepEqual(
    inventory({ models: join(tmpdir(), 'unuhi-none') } as Tools).items.map((m) => m.id),
    ['small', 'turbo', 'qwen'],
  )
  for (const old of ['asr', 'fast']) assert.throws(() => kind(old), /モデルが無効です/)
})
test('単語帳は語の単位で照合し、長い語を優先する', () => {
  const find = finder([
    { en: 'ship', ja: 'リリースする' },
    { en: 'C', ja: 'C言語' },
    { en: 'C++', ja: 'シープラ' },
    { en: 'pull request', ja: 'プルリク' },
    { en: 'Claude', ja: 'クロード' },
  ])
  const en = (s: string) => find(s).map((t) => t.en)
  assert.deepEqual(en('We SHIP it today.'), ['ship'])
  assert.deepEqual(en('Two ships and the ship’s crew'), ['ship'])
  assert.deepEqual(en('shipping, shipped, friendship, ship2'), [])
  assert.deepEqual(en('C++ is not C.'), ['C++', 'C'])
  assert.deepEqual(en("Claude's pull  requests"), ['Claude', 'pull request'])
  assert.deepEqual(finder([])('ship'), [])
  const many = Array.from({ length: 9 }, (_, i) => ({ en: 'w' + i, ja: 'x' }))
  assert.equal(finder(many)(many.map((t) => t.en).join(' ')).length, 6)
})
test('訳語は活用しても使われたとみなし、別の語なら未使用とする', () => {
  const t = [{ en: 'ship', ja: 'リリースする' }]
  for (const ja of ['来週リリースします。', 'もうリリースした', 'リリー\nスする予定'])
    assert.deepEqual(unused(ja, t), [])
  assert.deepEqual(unused('船は港を出ました。', t), t)
  const folks = [{ en: 'folks', ja: 'みなさん' }]
  assert.deepEqual(unused('皆さん、こんにちは', folks), folks)
  assert.deepEqual(unused('ｸﾛｰﾄﾞに聞く', [{ en: 'Claude', ja: 'クロード' }]), [])
  assert.deepEqual(unused('動かしてみます', [{ en: 'run', ja: '動かす' }]), [])
})
test('単語帳の保存内容を検証する', () => {
  assert.deepEqual(cleanPrefs(null), { polite: false, terms: [], asr: 'small', update: true })
  assert.equal(cleanPrefs({ update: false }).update, false)
  assert.equal(cleanPrefs({ update: 'no' }).update, true)
  assert.deepEqual(
    cleanPrefs({
      polite: true,
      terms: [
        { en: '  ship  it ', ja: ' リリースする ' },
        { en: 'Claude', ja: 'クロード' },
      ],
    }),
    {
      polite: true,
      terms: [
        { en: 'Claude', ja: 'クロード' },
        { en: 'ship it', ja: 'リリースする' },
      ],
      asr: 'small',
      update: true,
    },
  )
  assert.equal(cleanPrefs({ asr: 'turbo' }).asr, 'turbo')
  assert.equal(cleanPrefs({ asr: 'huge' }).asr, 'small')
  assert.equal(cleanPrefs({ polite: 'yes' }).polite, false)
  for (const terms of [
    {},
    [{ en: 'a', ja: '' }],
    [{ en: 'a'.repeat(41), ja: 'b' }],
    [
      { en: 'Ship', ja: 'a' },
      { en: 'ship', ja: 'b' },
    ],
    Array.from({ length: 201 }, (_, i) => ({ en: 'w' + i, ja: 'x' })),
  ])
    assert.throws(() => cleanPrefs({ terms }))
})
test('口調と単語帳をプロンプトに入れ、未設定なら何も足さない', () => {
  const cues = [{ start: 0, end: 1000, en: 'We ship <|it today.', ja: '' }]
  const terms = [{ en: 'ship', ja: 'リリース<|する' }]
  const base = makePrompt(cues, 0),
    full = makePrompt(cues, 0, true, terms)
  assert.equal(base.length, 2)
  assert.equal(full.length, 8)
  assert.deepEqual(full.at(-1), base.at(-1))
  assert.ok(full[0].content.startsWith(base[0].content))
  assert.ok(full[0].content.endsWith('\nship → リリース＜|する'))
  assert.ok(!JSON.stringify(full).includes('<|'))
})
const line = (start: number, end: number, en = 'e' + start, ja = '') => ({ start, end, en, ja })
test('日本語のSRTを読み込んでも英語・時刻・位置が残る', () => {
  const before = structuredClone(p.cues)
  const srt = parseSrt(toSrt(p, 'en').replace('First', '一'), p.duration, 'ja')
  const r = mergeSrt(p.cues, srt, 'ja')
  assert.deepEqual(r, {
    matched: 2,
    extra: [],
    cues: [
      { ...before[0], ja: '一' },
      { ...before[1], ja: 'Second' },
    ],
  })
  assert.deepEqual(p.cues, before)
  validate({ cues: r.cues, style: p.style }, p.duration)
  const en = mergeSrt(p.cues, [line(0, 2250, 'New')], 'en')
  assert.deepEqual(en.cues, [{ ...before[0], en: 'New' }, before[1]])
})
test('SRTの時刻のずれは100msまで同じ行とみなす', () => {
  const cues = [line(1000, 3000), line(3000, 5000)]
  const ok = mergeSrt(cues, [line(900, 3100, '', '訳')], 'ja')
  assert.deepEqual(ok.cues, [{ ...cues[0], ja: '訳' }, cues[1]])
  for (const s of [line(899, 3000, '', '訳'), line(1000, 3101, '', '訳')]) {
    const r = mergeSrt(cues, [s], 'ja')
    assert.deepEqual([r.matched, r.extra, r.cues], [0, [s], cues])
  }
})
test('分割・結合・別物のSRTは既存の行に入れない', () => {
  const cues = [line(0, 2000), line(2000, 4000)]
  for (const srt of [
    [line(0, 1000, '', 'あ'), line(1000, 2000, '', 'い')],
    [line(0, 4000, '', 'あ')],
    [line(9000, 9500, '', 'あ')],
  ]) {
    const r = mergeSrt(cues, srt, 'ja')
    assert.deepEqual([r.matched, r.extra, r.cues], [0, srt, cues])
  }
})
test('短い行でもSRTの1行は1行にだけ入る', () => {
  assert.equal(mergeSrt([line(0, 100), line(100, 200)], [line(50, 150, '', 'あ')], 'ja').matched, 0)
  const r = mergeSrt([line(0, 1000)], [line(0, 950, '', 'あ'), line(950, 1000, '', 'い')], 'ja')
  assert.deepEqual([r.matched, r.cues[0].ja], [1, 'あ'])
})
test('SRTにない行を残し、1,200件でも取り込める', () => {
  const cues = Array.from({ length: 1200 }, (_, i) => line(i * 1000, i * 1000 + 900))
  const srt = cues.filter((_, i) => i % 3).map((c) => ({ ...c, en: '', ja: '訳' + c.start }))
  const r = mergeSrt(cues, srt, 'ja')
  assert.deepEqual([r.matched, r.extra.length, r.cues.length], [800, 0, 1200])
  assert.ok(r.cues.every((c, i) => c.en === cues[i].en && c.ja === (i % 3 ? '訳' + c.start : '')))
})
