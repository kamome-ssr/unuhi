import { createHash } from 'node:crypto'
import { basename, extname, join, resolve } from 'node:path'
import {
  rmdir,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import {
  type Cue,
  type Prefs,
  type Project,
  type Output,
  type Summary,
  type Reply,
  clock,
  clamp,
  defaults,
  natural,
  validate,
  toAss,
  toSrt,
} from './subtitles'
import { run, withTranslator, model, type Tools, type Job } from './runtime'

export const extensions = ['mp4', 'm4v', 'mov', 'webm', 'mkv']
export const playable = (file: string) => extensions.includes(extname(file).toLowerCase().slice(1))
export async function fileKey(file: string) {
  const s = await stat(file)
  if (!s.isFile() || !s.size) throw Error('動画ファイルを選択してください。')
  return createHash('sha256')
    .update(JSON.stringify([file, s.size, s.mtimeMs]))
    .digest('hex')
    .slice(0, 32)
}
export async function probe(t: Tools, file: string, job: Job): Promise<Project> {
  const key = await fileKey(file)
  const { out } = await run(
    t.ffprobe,
    ['-v', 'error', '-protocol_whitelist', 'file', '-show_streams', '-show_format', '-of', 'json', file],
    job,
    { label: '動画の読み込み' },
  )
  const { streams, format } = JSON.parse(out)
  const video = streams.find((v: any) => v.codec_type === 'video' && !v.disposition?.attached_pic)
  if (!video || !video.width || !video.height) throw Error('映像が見つかりません。別の動画を選んでください。')
  const angle =
    video.side_data_list?.find((d: any) => d.rotation != null)?.rotation || video.tags?.rotate || 0
  const [sn, sd] = String(video.sample_aspect_ratio || '1:1')
    .split(':')
    .map(Number)
  const sar = sn > 0 && sd > 0 ? sn / sd : 1
  let [width, height] = [video.width * sar, video.height].map((x) => Math.max(2, Math.round(x / 2) * 2))
  if (Math.abs(+angle) % 180 === 90) [width, height] = [height, width]
  const duration = Math.round((+video.duration || +format.duration) * 1000)
  if (!Number.isFinite(duration) || duration < 100) throw Error('動画の長さを確認できません。')
  const audio = streams.some((v: any) => v.codec_type === 'audio')
  return {
    key,
    file,
    name: basename(file),
    duration,
    width,
    height,
    audio,
    until: 0,
    cues: [],
    style: defaults(),
    phase: 'empty',
    asr: 'small',
    updated: Date.now(),
  }
}
type Word = { text: string; start: number; end: number }
type Segment = {
  text: string
  offsets: { from: number; to: number }
  tokens?: Array<{ text: string; offsets?: { from: number; to: number } }>
}
export function align(segments: Segment[], base: number, length: number) {
  const words: Word[] = []
  for (const s of segments) {
    const begin = clamp(s.offsets.from, 0, length),
      end = clamp(s.offsets.to, 0, length)
    if (begin >= end || !s.text.trim()) continue
    const pieces = s.text.trim().split(/\s+/)
    const tok = (s.tokens || []).filter((a) => !a.text.startsWith('[_') && a.text.trim())
    const spans: Array<{ start: number; end: number }> = []
    for (const a of tok) {
      if (!spans.length || /^\s/.test(a.text))
        spans.push({ start: a.offsets?.from ?? -1, end: a.offsets?.to ?? -1 })
      else spans.at(-1)!.end = a.offsets?.to ?? -1
    }
    let chars = 0
    for (const [idx, text] of pieces.entries()) {
      const span = spans.length === pieces.length ? spans[idx] : undefined
      const offset = (n: number) => begin + Math.round(((end - begin) * n) / (s.text.trim().length + 1))
      const from = span && span.start >= begin && span.start < end ? span.start : offset(chars)
      chars += text.length + 1
      const to = span && span.end > from && span.end <= end ? span.end : offset(chars)
      words.push({ text, start: from, end: to })
    }
  }
  const cues: Cue[] = []
  for (let i = 0; i < words.length; ) {
    const first = words[i]
    let j = i,
      soft = 0,
      n = 0
    while (j < words.length) {
      const w = words[j],
        next = words[j + 1]
      const len = w.end - first.start
      if (j > i && (n + w.text.length > 79 || len > 6800)) {
        if (soft > i) j = soft
        break
      }
      n += w.text.length + 1
      j++
      if (!next) break
      const bridge = /^(?:and|or|not|to|the|a|in|so|if|of|this|that|is|for)$/i.test(w.text)
      if (next.start - w.end > 850 && !(bridge && next.start - w.end < 1550)) {
        if (
          soft > i &&
          j - soft <= 3 &&
          /^(?:and|or|not|to|the|you|a|in|so|if|of|this|that|is|for)$/i.test(w.text)
        )
          j = soft
        break
      }
      if (/[.?!]["']?$/.test(w.text) && !/^(Mr|Mrs|Dr|Ms|Prof|e\.g|i\.e)\.$/i.test(w.text)) break
      if (/[,;:]$/.test(w.text) && j - i >= 3) {
        if (len >= 3400 || next.start - w.end >= 250) break
        soft = j
      } else if (n > 45 && /^(and|but|while|because|so|which|then|or|if|that|when)$/i.test(next.text))
        soft = j
    }
    const en = words
      .slice(i, j)
      .map((w) => w.text)
      .join(' ')
      .replace(/\s+([.,!?])/g, '$1')
      .trim()
    const start = Math.max(cues.at(-1)?.end || base, base + Math.max(0, first.start - 65, first.end - 1950))
    const ceiling = base + Math.min(length, words[j]?.start ?? length)
    const end = Math.min(ceiling, Math.max(start + 650, base + words[j - 1].end + 95))
    if (end - start >= 20) cues.push({ start, end, en, ja: '' })
    else if (cues.length) cues.at(-1)!.en += ' ' + en
    i = j
  }
  return cues
}
const input = (file: string) => ['-protocol_whitelist', 'file', '-i', file]
const quiet = ['-nostdin', '-hide_banner', '-y']
const clean = (t: Tools) => mkdtemp(join(t.root, 'work-'))
export function voicedRanges(log: string, length: number) {
  const spans: Array<[number, number]> = []
  let start = 0
  for (const m of log.matchAll(/silence_end: ([\d.]+)\s*\|\s*silence_duration: ([\d.]+)/g)) {
    const to = Math.round(+m[1] * 1000),
      from = Math.max(0, to - Math.round(+m[2] * 1000))
    if (from >= length) break
    if (to - from < (from < 50 || to >= length - 100 ? 700 : 2600)) continue
    if (from > start + 110) spans.push([start, Math.min(length, from + 170)])
    start = Math.max(0, to - 170)
    if (to >= length - 50) start = length
  }
  if (length - start >= 120) spans.push([start, length])
  return spans
}
export function chunkEnd(log: string, total: number) {
  if (total <= 190000) return total
  let cut = 180000,
    diff = Infinity
  for (const m of log.matchAll(/silence_end: ([\d.]+)\s*\|\s*silence_duration: ([\d.]+)/g)) {
    const end = +m[1] * 1000,
      start = end - +m[2] * 1000
    const x = clamp(180000, start + 60, end - 60)
    if (Math.abs(x - 180000) < diff && x > 171000 && x < 189000) {
      cut = Math.round(x)
      diff = Math.abs(cut - 180000)
    }
  }
  return cut
}
async function listen(t: Tools, p: Project, job: Job, checkpoint: () => Promise<void>) {
  // A cancelled chunk is transcribed again from its start, so drop what it already produced.
  p.cues = p.cues.filter((c) => c.start < p.until)
  let cpu = false
  const asr = await model(t, p.asr, job)
  const wd = await clean(t)
  try {
    while (p.until < p.duration) {
      job.signal.throwIfAborted()
      const base = p.until,
        remaining = p.duration - base,
        upto = Math.min(190000, remaining)
      const detail = clock(base, 0) + ' / ' + clock(p.duration, 0)
      job.progress({ stage: '音声を抽出中', detail, fraction: base / p.duration })
      const { log } = await run(
        t.ffmpeg,
        [
          ...quiet,
          '-ss',
          String(base / 1000),
          ...input(p.file),
          '-t',
          String(upto / 1000),
          '-map',
          '0:a:0',
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-c:a',
          'pcm_s16le',
          '-af',
          'aresample=16000:async=1:first_pts=0,silencedetect=n=-48dB:d=0.26',
          'chunk.wav',
        ],
        job,
        { cwd: wd, label: '音声の抽出' },
      )
      const span = chunkEnd(log, remaining)
      const wavSize = (await stat(join(wd, 'chunk.wav'))).size
      const len = Math.min(span, Math.floor(Math.max(0, wavSize - 78) / 32))
      for (const [from, to] of voicedRanges(log, len)) {
        const update = (ratio: number) => {
          const now = base + from + (to - from) * ratio
          job.progress({
            stage: '英語を文字起こし中',
            detail:
              clock(now, 0) + ' / ' + clock(p.duration, 0) + (cpu ? '　・　GPUを使えないため低速です' : ''),
            fraction: now / p.duration,
          })
        }
        update(0)
        await run(
          t.ffmpeg,
          [
            ...quiet,
            '-loglevel',
            'error',
            '-ss',
            String(from / 1000),
            '-i',
            'chunk.wav',
            '-t',
            String((to - from) / 1000),
            '-c:a',
            'pcm_s16le',
            'speech.wav',
          ],
          job,
          { cwd: wd, label: '無音区間の調整' },
        )
        const args = [
          '-m',
          asr,
          '-f',
          'speech.wav',
          '-l',
          'en',
          '-ojf',
          '-of',
          'segment',
          '-pp',
          '-bs',
          '3',
          '-bo',
          '3',
          '-ml',
          '140',
          '-sow',
          '-t',
          '4',
          '-sns',
        ]
        const opts = {
          cwd: wd,
          label: '英語の文字起こし',
          onData: (s: string) => {
            const m = s.match(/progress\s*=\s*(\d+)%/)
            if (m) update(+m[1] / 100)
          },
        }
        try {
          await run(t.whisper, cpu ? [...args, '-ng'] : args, job, opts)
        } catch (e) {
          job.signal.throwIfAborted()
          if (cpu || process.platform !== 'darwin') throw e
          cpu = true
          update(0)
          await run(t.whisper, [...args, '-ng'], job, opts)
        }
        const result = JSON.parse(await readFile(join(wd, 'segment.json'), 'utf8'))
        p.cues.push(...align(result.transcription, base + from, to - from))
      }
      p.until += span
      await checkpoint()
    }
    if (!p.cues.length) {
      p.until = 0
      p.phase = 'empty'
      await checkpoint()
      throw Error(
        '英語の音声を検出できませんでした。音声トラックや音量を確認するか、手動で字幕を追加してください。',
      )
    }
    p.phase = 'translate'
    await checkpoint()
  } finally {
    await rm(wd, { recursive: true, force: true })
  }
}
export async function generate(
  t: Tools,
  p: Project,
  job: Job,
  checkpoint: () => Promise<void>,
  prefs: Prefs,
  local = true, // false stops after the transcription, for a translation made elsewhere.
) {
  if (p.phase === 'empty') {
    if (!p.audio) throw Error('音声トラックがありません。SRTの読み込みか手動追加をお使いください。')
    p.phase = 'listen'
    p.until = 0
    await checkpoint()
  }
  if (p.phase === 'listen') await listen(t, p, job, checkpoint)
  if (p.phase !== 'translate') return
  const total = p.cues.length
  const all = async (translate: (cues: Cue[], index: number) => Promise<string>) => {
    for (const [i, c] of p.cues.entries()) {
      job.signal.throwIfAborted()
      if (!c.en.trim() || c.ja.trim()) continue
      job.progress({
        stage: '日本語に翻訳中',
        detail: `${i + 1} / ${total}　${c.en.slice(0, 50)}`,
        fraction: i / total,
      })
      c.ja = await translate(p.cues, i)
      if (i % 8 === 0) await checkpoint()
    }
  }
  if (local) await withTranslator(t, job, prefs, all)
  p.phase = 'done'
  await checkpoint()
}
const kbps = (w: number, h: number) => clamp(Math.round(w * h * 0.004), 1500, 42000)
export const mp4Bytes = (p: Pick<Project, 'width' | 'height' | 'duration'>) =>
  Math.round((kbps(p.width, p.height) + 192) * 125 * (p.duration / 1000))
function encoding(w: number, h: number) {
  const bitrate = kbps(w, h) + 'k'
  return process.platform === 'darwin'
    ? ['-c:v', 'h264_videotoolbox', '-allow_sw', '1', '-b:v', bitrate]
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18']
}
function report(job: Job, p: Project, stage: string) {
  let last = 0
  return (s: string) => {
    const m = s.match(/out_time_us=(\d+)/)
    if (m && Date.now() - last > 140) {
      last = Date.now()
      const ms = +m[1] / 1000
      job.progress({
        stage,
        detail: clock(ms, 0) + ' / ' + clock(p.duration, 0),
        fraction: clamp(ms / p.duration, 0, 0.999),
      })
    }
  }
}
async function transcode(t: Tools, p: Project, job: Job, path: string, wd: string, proxy: boolean) {
  const scale = proxy ? Math.min(1, 1280 / Math.max(p.width, p.height)) : 1
  const [w, h] = [p.width, p.height].map((x) => Math.max(2, Math.round((x * scale) / 2) * 2))
  const filters = [`scale=${w}:${h}`, 'setsar=1', 'format=yuv420p']
  if (!proxy) {
    await mkdir(join(wd, 'fonts'))
    await copyFile(t.font, join(wd, 'fonts', 'BIZUDGothic-Bold.ttf'))
    await writeFile(join(wd, 'burn.ass'), toAss(p))
    filters.push('ass=filename=burn.ass:fontsdir=fonts')
  }
  const stage = proxy ? 'プレビュー動画を作成中' : '字幕を焼き込み中'
  job.progress({ stage, detail: clock(0, 0) + ' / ' + clock(p.duration, 0), fraction: 0 })
  await run(
    t.ffmpeg,
    [
      ...quiet,
      '-loglevel',
      'warning',
      '-progress',
      'pipe:1',
      '-nostats',
      ...input(p.file),
      '-map',
      '0:V:0',
      '-map',
      '0:a:0?',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-vf',
      filters.join(','),
      ...encoding(w, h),
      '-pix_fmt',
      'yuv420p',
      '-tag:v',
      'avc1',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      '-t',
      String(p.duration / 1000),
      '-f',
      'mp4',
      path,
    ],
    job,
    { cwd: wd, label: 'MP4の作成', onData: report(job, p, stage) },
  )
}
export const preview = (t: Tools, p: Project) => join(t.root, 'preview-' + p.key + '.mp4')
export async function proxyVideo(t: Tools, p: Project, job: Job) {
  const wd = await clean(t)
  try {
    const path = join(wd, 'preview.mp4')
    await transcode(t, p, job, path, wd, true)
    await rename(path, preview(t, p))
  } finally {
    await rm(wd, { recursive: true, force: true })
  }
}
export function stemOf(name: string) {
  return (
    basename(name, extname(name))
      .replace(/[\\/:?*\x00-\x1f]/g, '_')
      .slice(0, 54) || 'movie'
  )
}
// File names for one shared folder. Compared the way macOS volumes usually do.
export function stems(names: string[]) {
  const used = new Set<string>()
  return names.map((name) => {
    const base = stemOf(name)
    for (let n = 1; ; n++) {
      const stem = n > 1 ? base + '_' + n : base,
        id = stem.normalize('NFC').toLowerCase()
      if (used.has(id)) continue
      used.add(id)
      return stem
    }
  })
}
export const timeTag = () => new Date().toLocaleString('sv-SE', { hour12: false }).replace(/\D/g, '')
export async function exportInto(
  t: Tools,
  p: Project,
  formats: Output[],
  folder: string,
  stem: string,
  job: Job,
  outputs: string[] = [],
) {
  validate(p, p.duration)
  if (!formats.length || !p.cues.length) throw Error('字幕と出力形式を確認してください。')
  if (formats.some((f) => f !== 'en') && p.cues.some((c) => !c.ja.trim()))
    throw Error(
      '日本語が空欄の字幕があります。「要確認」で絞り込んで入力するか、不要な字幕を削除してください。',
    )
  if (formats.includes('en') && !p.cues.some((c) => c.en.trim())) throw Error('英語の原文がありません。')
  // Put the subtitles on disk first so a failed or stopped render never discards them.
  for (const f of ['srt', 'ass', 'en'] as Output[]) {
    if (!formats.includes(f)) continue
    const name = stem + (f === 'en' ? '.en.srt' : '.ja.' + f)
    await writeFile(join(folder, name), f === 'ass' ? toAss(p) : toSrt(p, f === 'en' ? 'en' : 'ja'), {
      flag: 'wx',
    })
    outputs.push(name)
  }
  if (formats.includes('mp4')) {
    const wd = await clean(t),
      file = join(folder, '.rendering.mp4')
    try {
      await transcode(t, p, job, file, wd, false)
      job.signal.throwIfAborted()
      await rename(file, join(folder, stem + '.ja.mp4'))
      outputs.push(stem + '.ja.mp4')
    } finally {
      await rm(file, { force: true })
      await rm(wd, { recursive: true, force: true })
    }
  }
}
export async function exportProject(t: Tools, p: Project, formats: Output[], parent: string, job: Job) {
  const stem = stemOf(p.name)
  const folder = await mkdtemp(join(parent, stem + '_字幕_' + timeTag() + '-'))
  const outputs: string[] = []
  try {
    await exportInto(t, p, formats, folder, stem, job, outputs)
    return { folder, outputs }
  } catch (err: any) {
    if (!outputs.length) await rmdir(folder).catch(() => {})
    if (outputs.length)
      throw Error(
        (job.signal.aborted ? 'MP4の作成を中止しました。' : err.message) +
          '\n字幕ファイルは次の場所に保存されています。\n' +
          folder,
      )
    throw err
  }
}
// Videos below the given paths, up to three folders deep. Links and hidden files are skipped.
export async function collect(paths: string[], signal: AbortSignal, limit = 500) {
  const files = new Set<string>(),
    failed: string[] = []
  const add = (path: string) => {
    if (basename(path).startsWith('.') || !playable(path)) return
    files.add(path)
    if (files.size > limit) throw Error(`動画が${limit}本を超えています。フォルダを分けて追加してください。`)
  }
  const walk = async (dir: string, depth: number) => {
    signal.throwIfAborted()
    const list = await readdir(dir, { withFileTypes: true }).catch(() => {
      failed.push(basename(dir))
      return []
    })
    for (const d of list) {
      if (d.name.startsWith('.')) continue
      if (d.isFile()) add(join(dir, d.name))
      else if (d.isDirectory() && depth < 3) await walk(join(dir, d.name), depth + 1)
    }
  }
  for (const raw of paths) {
    const path = resolve(raw),
      s = await stat(path).catch(() => undefined)
    if (s?.isDirectory()) await walk(path, 0)
    else if (s?.isFile()) add(path)
    else failed.push(basename(path))
  }
  return { files: [...files].sort(natural), failed }
}
export async function writeSheets(folder: string, stem: string, list: string[]) {
  for (const [i, text] of list.entries())
    await writeFile(join(folder, `${stem}.翻訳用-${i + 1}.txt`), text, { flag: 'wx' })
}
// Text files among the given paths, or directly inside the given folders.
export async function readReplies(paths: string[]) {
  const text = (name: string) => /\.(?:txt|md)$/i.test(name) && !name.startsWith('.')
  const files: string[] = [],
    list: Reply[] = []
  for (const path of paths) {
    if (!(await stat(path)).isDirectory()) files.push(path)
    else
      for (const d of await readdir(path, { withFileTypes: true }))
        if (d.isFile() && text(d.name)) files.push(join(path, d.name))
  }
  for (const file of [...new Set(files)].sort(natural)) {
    if ((await stat(file)).size > 4000000) throw Error('ファイルが大きすぎます。\n' + basename(file))
    list.push({ name: basename(file), text: await readFile(file, 'utf8') })
  }
  if (!list.length) throw Error('テキストファイル（.txt / .md）が見つかりません。')
  return list
}
export const brief = (e: any) =>
  String(e?.message || e)
    .split('\n')[0]
    .slice(0, 160)
export const diskFull = (e: any) => e?.code === 'ENOSPC' || /空き容量がありません/.test(String(e?.message))
// Runs one video at a time. A failure moves on to the next one; a stop or a full disk ends the run.
export async function each<T>(
  items: T[],
  signal: AbortSignal,
  step: (item: T, index: number) => Promise<void>,
): Promise<Summary> {
  const r = { done: 0, failed: 0, stopped: false, full: false }
  for (const [i, item] of items.entries()) {
    if (signal.aborted) break
    try {
      await step(item, i)
      r.done++
    } catch (e) {
      if (signal.aborted) break
      if (diskFull(e)) {
        r.full = true
        return r
      }
      r.failed++
    }
  }
  r.stopped = signal.aborted && r.done + r.failed < items.length
  return r
}
