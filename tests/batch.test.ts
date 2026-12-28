import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  about,
  byName,
  defaults,
  found,
  pending,
  remaining,
  stateOf,
  toEntry,
  type Project,
} from '../src/subtitles'
import { collect, each, exportInto, mp4Bytes, stems } from '../src/media'
import type { Job, Tools } from '../src/runtime'

const movie = (more: Partial<Project> = {}): Project => ({
  key: 'k',
  file: '/v/第1章/a.mp4',
  name: 'a.mp4',
  width: 1920,
  height: 1080,
  duration: 3600000,
  audio: true,
  phase: 'done',
  until: 0,
  updated: 0,
  asr: 'small',
  style: defaults(),
  cues: [{ start: 0, end: 1000, en: 'Hi', ja: 'やあ' }],
  ...more,
})
const live = () => new AbortController().signal
const temp = async (fn: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), 'koto-batch-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
test('一覧の状態は進み具合・失敗・書き出しから決まる', () => {
  assert.equal(stateOf(movie()), 'ready')
  assert.equal(stateOf(movie({ exported: 1 })), 'exported')
  assert.equal(stateOf(movie({ phase: 'empty' })), 'new')
  assert.equal(stateOf(movie({ phase: 'empty', audio: false })), 'silent')
  assert.equal(stateOf(movie({ phase: 'listen' })), 'partial')
  assert.equal(stateOf(movie({ phase: 'translate', error: 'x' })), 'failed')
  assert.equal(stateOf(movie({ error: 'x' })), 'ready')
  assert.equal(pending(movie()), false)
  assert.equal(pending(movie({ phase: 'empty', audio: false })), false)
  assert.equal(pending(movie({ phase: 'translate', audio: false })), true)
  const cues = [...movie().cues, { start: 1000, end: 2000, en: 'x', ja: ' ' }]
  const e = toEntry(movie({ cues }), '第1章', 5)
  assert.deepEqual([e.count, e.blank, e.error, e.folder], [2, 1, '', '第1章'])
})
test('番号は数の順に並べ、検索は全角・大小文字・フォルダ名に対応する', () => {
  const list = ['Lesson 10', 'lesson 2', 'Lesson 1'].map((name) => toEntry(movie({ name }), 'Ｗeek', 0))
  assert.deepEqual(
    list.sort(byName).map((e) => e.name),
    ['Lesson 1', 'lesson 2', 'Lesson 10'],
  )
  const chapters = ['第10章', '第2章'].map((f) => toEntry(movie(), f, 0)).sort(byName)
  assert.equal(chapters[0].folder, '第2章')
  for (const q of ['', 'ＬＥＳＳＯＮ 1', 'week']) assert.ok(found(list[0], q))
  assert.ok(!found(list[0], '1week'))
})
test('残り時間は1分たつまで出さず、粗く丸める', () => {
  assert.equal(remaining(59000, 600000, 600000), 0)
  assert.equal(remaining(120000, 30000, 600000), 0)
  assert.equal(remaining(120000, 600000, 1200000), 240000)
  assert.deepEqual([30000, 240000, 38 * 60000, 80 * 60000, 145 * 60000].map(about), [
    'まもなく',
    '約4分',
    '約40分',
    '約80分',
    '約2.5時間',
  ])
})
test('フォルダは3階層下まで探し、隠しファイル・リンク・対象外・重複を除く', () =>
  temp(async (dir) => {
    await mkdir(join(dir, '1/2/3/4'), { recursive: true })
    await mkdir(join(dir, '.hidden'))
    for (const f of [
      '10.mp4',
      '2.MOV',
      '._2.MOV',
      'note.txt',
      '1/2/3/deep.mkv',
      '1/2/3/4/no.mp4',
      '.hidden/no.mp4',
    ])
      await writeFile(join(dir, f), 'x')
    await symlink(dir, join(dir, '1/loop'))
    const r = await collect([dir, join(dir, '2.MOV'), join(dir, 'missing.mp4')], live())
    assert.deepEqual(
      r.files.map((f) => f.slice(dir.length + 1)),
      ['1/2/3/deep.mkv', '2.MOV', '10.mp4'],
    )
    assert.deepEqual(r.failed, ['missing.mp4'])
    await assert.rejects(collect([dir], live(), 2), /2本を超えています/)
    await assert.rejects(collect([dir], AbortSignal.abort()))
  }))
test('1つのフォルダに書き出すファイル名は重ならない', () => {
  const long = 'あ'.repeat(60)
  const list = stems(['a.mp4', 'A.mov', 'a_2.mp4', long + '1.mp4', long + '2.mp4', 'が.mp4', 'か\u3099.mp4'])
  assert.deepEqual(list.slice(0, 3), ['a', 'A_2', 'a_2_2'])
  assert.equal(new Set(list.map((s) => s.normalize('NFC').toLowerCase())).size, list.length)
})
test('同じフォルダに続けて書き出し、空欄のある動画では何も書かない', () =>
  temp(async (dir) => {
    const job: Job = { signal: live(), progress: () => {} }
    await exportInto({} as Tools, movie(), ['srt', 'ass'], dir, 'a', job)
    await exportInto({} as Tools, movie(), ['srt', 'en'], dir, 'a_2', job)
    const files = ['a.ja.ass', 'a.ja.srt', 'a_2.en.srt', 'a_2.ja.srt']
    assert.deepEqual((await readdir(dir)).sort(), files.sort())
    const blank = movie({ cues: [{ start: 0, end: 1000, en: 'Hi', ja: '' }] })
    await assert.rejects(exportInto({} as Tools, blank, ['srt'], dir, 'b', job), /空欄/)
    assert.equal((await readdir(dir)).length, 4)
  }))
test('1本の失敗では止まらず、停止と空き容量不足では止まる', async () => {
  const seen: number[] = []
  const go = (signal: AbortSignal, fn: (n: number) => void) => {
    seen.length = 0
    return each([1, 2, 3], signal, async (n) => {
      seen.push(n)
      fn(n)
    })
  }
  const boom = (at: number, e: unknown) => (n: number) => {
    if (n === at) throw e
  }
  assert.deepEqual(await go(live(), boom(1, Error('x'))), { done: 2, failed: 1, stopped: false, full: false })
  for (const e of [
    Object.assign(Error('x'), { code: 'ENOSPC' }),
    Error('失敗\nディスクに空き容量がありません。'),
  ]) {
    assert.deepEqual(await go(live(), boom(2, e)), { done: 1, failed: 0, stopped: false, full: true })
    assert.deepEqual(seen, [1, 2])
  }
  const c = new AbortController()
  const stopAt = (n: number) => {
    if (n !== 2) return
    c.abort()
    throw Error('x')
  }
  assert.deepEqual(await go(c.signal, stopAt), { done: 1, failed: 0, stopped: true, full: false })
  assert.deepEqual(seen, [1, 2])
})
test('MP4の見込みは1時間のフルHDで約3.8 GB', () => {
  assert.equal(Math.round(mp4Bytes(movie()) / 1e8), 38)
})
