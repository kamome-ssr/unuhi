export type Point = { x: number; y: number }
export type Style = Point & { size: number; look: 'white' | 'yellow' | 'box' }
export interface Cue {
  start: number
  end: number
  en: string
  ja: string
  position?: Point
}
export type Edit = { cues: Cue[]; style: Style }
export type Asr = 'small' | 'turbo'
export interface Project extends Edit {
  key: string
  file: string
  name: string
  width: number
  height: number
  duration: number
  audio: boolean
  phase: 'empty' | 'listen' | 'translate' | 'done'
  until: number
  updated: number
  asr: Asr
  error?: string // Why the last batch run failed. Cleared by a retry or an edit.
  exported?: number // When it was last exported. Cleared by an edit.
}
// The speech model may change only while nothing has been transcribed yet.
export const asrOpen = (p: Pick<Project, 'phase' | 'until'>) =>
  p.phase === 'empty' || (p.phase === 'listen' && !p.until)
export type View = Project & { media: string; missing: Record<ModelId, number> }
export type State = 'new' | 'silent' | 'partial' | 'heard' | 'ready' | 'exported' | 'failed'
export type Entry = Pick<Project, 'key' | 'name' | 'duration' | 'phase' | 'until' | 'audio' | 'asr'> & {
  folder: string
  count: number
  blank: number
  bare: number // Lines with English but no Japanese yet.
  state: State
  error: string
  bytes: number // Expected size once rendered as MP4.
}
export type Library = { items: Entry[]; missing: Record<ModelId, number>; waiting: string[] }
export type Picked = 'one' | 'many' | 'none'
export type Added = { added: number; known: number; failed: string[] }
export type Batch = {
  kind: 'make' | 'hear' | 'export'
  total: number
  index: number
  key: string
  name: string
  stage: string
  fraction: number // Progress inside the current video.
  failed: number
  left: number // Estimated milliseconds to go. 0 while unknown.
}
export type Summary = { done: number; failed: number; stopped: boolean; full: boolean }
export type Exported = Summary & { folder: string; notes: string[] }
export type Progress = { stage: string; detail: string; fraction: number }
export type ModelId = Asr | 'qwen'
export type ModelInfo = { id: ModelId; size: number; disk: number; state: 'ready' | 'partial' | 'none' }
export type Models = { folder: string; items: ModelInfo[] }
// 'none' has no update source, 'moved' and 'locked' cannot be replaced where they are.
export type Update = {
  state: 'none' | 'moved' | 'locked' | 'idle' | 'checking' | 'loading' | 'ready' | 'latest' | 'failed'
  version: string
  next: string
  note: string
}
export type Output = 'mp4' | 'srt' | 'ass' | 'en'
export const defaults = (): Style => ({ x: 50, y: 85, size: 5.3, look: 'white' })
export const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))
export function clock(ms: number, decimals = 3, short = false) {
  ms = Math.round(Math.max(0, ms))
  const [h, m, s] = [3600000, 60000, 1000].map((unit, i) =>
    String(Math.floor(ms / unit) % (i ? 60 : 1000000)).padStart(2, '0'),
  )
  return (
    (short && h === '00' ? '' : h + ':') +
    m +
    ':' +
    s +
    (decimals
      ? '.' +
        String(ms % 1000)
          .padStart(3, '0')
          .slice(0, decimals)
      : '')
  )
}
export function parseClock(text: string) {
  const m = text.trim().match(/^(?:(?:(\d+):)?(\d{1,2}):)?(\d{1,6})(?:[.,](\d{1,3}))?$/)
  if (!m || +(m[2] || 0) > 59 || (m[2] && +m[3] > 59)) return NaN
  return (+(m[1] || 0) * 3600 + +(m[2] || 0) * 60 + +m[3]) * 1000 + Number((m[4] || '').padEnd(3, '0'))
}
export function findCue(cues: Cue[], t: number) {
  let left = 0,
    right = cues.length
  while (left < right) {
    const m = (left + right) >>> 1
    if (cues[m].end <= t) left = m + 1
    else right = m
  }
  return cues[left]?.start <= t ? left : -1
}
export function validate(edit: Edit, duration: number) {
  const point = (p: Point) => [p.x, p.y].every((x) => Number.isFinite(x) && x >= 0 && x <= 100)
  if (
    !point(edit.style) ||
    !Number.isFinite(edit.style.size) ||
    edit.style.size < 2 ||
    edit.style.size > 10 ||
    !['white', 'yellow', 'box'].includes(edit.style.look)
  )
    throw Error('スタイルの値が正しくありません。')
  if (!Array.isArray(edit.cues) || edit.cues.length > 50000) throw Error('字幕が多すぎます。')
  let last = 0
  for (const [i, c] of edit.cues.entries()) {
    if (
      !Number.isInteger(c.start) ||
      !Number.isInteger(c.end) ||
      c.start < last ||
      c.end - c.start < 20 ||
      c.end > duration
    )
      throw Error(`字幕 ${i + 1} の時刻が不正です。前後の字幕や動画の長さを確認してください。`)
    if (c.position && !point(c.position)) throw Error('字幕の位置が正しくありません。')
    if ([c.en, c.ja].some((t) => typeof t !== 'string' || t.length > 4000))
      throw Error('字幕の文が長すぎます。分割してください。')
    last = c.end
  }
}
export function parseSrt(raw: string, duration: number, language: 'ja' | 'en'): Cue[] {
  const cues: Cue[] = []
  for (const block of raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n+/)) {
    const rows = block.trim().split('\n')
    if (/^\d+$/.test(rows[0])) rows.shift()
    const times = rows
      .shift()
      ?.trim()
      .split(/\s*-->\s*/)
    if (!times || times.length !== 2)
      throw Error(`字幕 ${cues.length + 1} の時間を読み取れません。UTF-8 の SRT を選んでください。`)
    const start = parseClock(times[0]),
      end = Math.min(duration, parseClock(times[1].split(/\s+/)[0]))
    const text = rows
      .join('\n')
      .replace(/<\/?(?:i|b|u|font)(?:\s[^>]*)?>/gi, '')
      .trim()
    if (!text || text.includes('\uFFFD') || text.includes('-->'))
      throw Error(`字幕 ${cues.length + 1} の本文を確認してください。`)
    cues.push({ start, end, ja: language === 'ja' ? text : '', en: language === 'en' ? text : '' })
  }
  validate({ cues, style: defaults() }, duration)
  return cues
}
// An SRT line within this many milliseconds of an existing line is the same line.
const near = 100
export type Merged = { cues: Cue[]; matched: number; extra: Cue[] } // extra: SRT lines with no counterpart.
// Puts one language into the lines that share its timing. Everything else stays as it is.
// Allowing less than half of a line's length keeps the pairs one to one. Both lists must be valid.
export function mergeSrt(cues: Cue[], srt: Cue[], lang: 'ja' | 'en'): Merged {
  const next = [...cues],
    extra: Cue[] = []
  for (const s of srt) {
    const i = findCue(cues, Math.floor((s.start + s.end) / 2)),
      c = cues[i],
      room = c ? Math.min(near, Math.floor((c.end - c.start - 1) / 2)) : 0
    if (c && Math.abs(c.start - s.start) <= room && Math.abs(c.end - s.end) <= room)
      next[i] = { ...c, [lang]: s[lang] }
    else extra.push(s)
  }
  return { cues: next, matched: srt.length - extra.length, extra }
}
const weight = (ch: string) =>
  /[\u0020-\u007e\uff61-\uff9f]/.test(ch) ? 0.5 : /[\u0300-\u036f\u3099\u309a\ufe0f]/.test(ch) ? 0 : 1
function units(t: string) {
  return Array.from(t).reduce((n, c) => n + weight(c), 0)
}
// Use BIZ UDGothic's 1em Japanese and 0.5em Latin advances in both renderers.
function wrap(text: string, limit: number) {
  const lines: string[] = []
  for (let part of text.trim().replace(/\r/g, '').split(/\n+/)) {
    let buf = Array.from(part.trim())
    while (buf.length) {
      let n = 0,
        w = 0,
        stop = 0
      while (n < buf.length && w + weight(buf[n]) <= limit + 0.00001) {
        const ch = buf[n++]
        w += weight(ch)
        if (w > limit * 0.53 && /[\s、。，！？・,!?]/.test(ch)) stop = n
      }
      if (n < buf.length) {
        if (stop) n = stop
        else if (
          n > 1 &&
          (/[、。！？」）』ぁぃぅぇぉゃゅょっー]/.test(buf[n]) || /[「『（]/.test(buf[n - 1]))
        )
          n--
      }
      const line = buf.splice(0, Math.max(1, n)).join('').trim()
      if (line) lines.push(line)
    }
  }
  return lines
}
export function layout(c: Cue, s: Style, p: Pick<Project, 'width' | 'height'>) {
  const { width: W, height: H } = p
  const margin = Math.min(H, W) * 0.038
  // Keep line breaks explicit. All offsets refer to the displayed frame, never its letterbox.
  let font = (H * s.size) / 100,
    lines: string[] = []
  for (let k = 0; k < 35; k++) {
    lines = wrap(c.ja, (W - 2 * margin - font * 0.45) / font)
    if (lines.length * 1.18 * font <= H * 0.88 || k === 34) break
    font *= 0.88
  }
  const w = Math.max(1, ...lines.map(units)) * font + font * 0.4,
    h = lines.length * font * 1.18 + font * 0.22
  const pos = c.position || s
  const x = clamp((pos.x * W) / 100, w / 2 + margin, W - w / 2 - margin)
  const y = clamp((pos.y * H) / 100, h / 2 + margin, H - h / 2 - margin)
  return { x, y, font, lines, outline: font * (s.look === 'box' ? 0.13 : 0.073), w, h }
}
export function toSrt(p: Project, lang: 'ja' | 'en' = 'ja') {
  const ts = (ms: number) => clock(ms).replace('.', ',')
  return p.cues
    .filter((c) => c[lang].trim())
    .map((c, i) => {
      const body =
        lang === 'ja' ? layout(c, p.style, p).lines.join('\n') : c.en.trim().replace(/\n\s*\n/g, '\n')
      return `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${body}\n`
    })
    .join('\n')
    .replace(/\r?\n/g, '\r\n')
}
export function toAss(p: Project) {
  const s = p.style
  const ts = (ms: number) => clock(Math.round(ms / 10) * 10, 2).replace(/^0(?=\d:)/, '')
  const color = s.look === 'yellow' ? '&H0061E3FF' : '&H00FFFFFF'
  const bg = s.look === 'box' ? '&H360E0D0D' : '&H00100F0F'
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${p.width}
PlayResY: ${p.height}
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: JP,BIZ UDGothic,48,${color},${color},${bg},${bg},-1,0,0,0,100,100,0,0,${s.look === 'box' ? 3 : 1},3,0,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
  const events = p.cues
    .map((c) => {
      const { lines, font, x, y, outline } = layout(c, s, p)
      return lines
        .map((line, i) => {
          // ASS override delimiters are never accepted from editable text.
          const safe = line
            .replaceAll('\\', '＼')
            .replaceAll('{', '｛')
            .replaceAll('}', '｝')
            .replace(/[\x00-\x1f]/g, ' ')
          const cy = y + (i - (lines.length - 1) / 2) * font * 1.18
          return `Dialogue: 0,${ts(c.start)},${ts(c.end)},JP,,0,0,0,,{\\an5\\pos(${x.toFixed(2)},${cy.toFixed(2)})\\fs${font.toFixed(2)}\\bord${outline.toFixed(2)}}${safe}\n`
        })
        .join('')
    })
    .join('')
  return header + events
}
export function demoCues(): Cue[] {
  return [
    ['Watch the light move across the Moon.', '月を照らす光の移り変わりを見てみましょう。'],
    ['The Moon reflects sunlight.', '月は太陽の光を反射しています。'],
    ['We see different parts of its sunlit side.', '地球から見える明るい部分は日々変わります。'],
    ['Notice the shadows near the edge of the light.', '光と影の境目に注目してください。'],
    ['They reveal the shapes of the craters.', '影がクレーターの形を浮かび上がらせます。'],
  ].map(([en, ja], i) => ({ start: i * 4000, end: (i + 1) * 4000, en, ja }))
}
export type Term = { en: string; ja: string }
export type Prefs = { polite: boolean; terms: Term[]; asr: Asr; update: boolean; damaged?: boolean }
export function cleanPrefs(raw: any): Prefs {
  const list = raw?.terms ?? []
  if (!Array.isArray(list)) throw Error('単語帳を読み込めません。')
  if (list.length > 200) throw Error('単語帳に登録できるのは200語までです。')
  const seen = new Set<string>()
  const terms = list.map((r: any): Term => {
    const [en, ja] = [r?.en, r?.ja].map((s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''))
    if (!en || !ja) throw Error('英語と日本語の両方を入力してください。')
    if (en.length > 40 || ja.length > 40)
      throw Error('英語と日本語は、それぞれ40文字以内で入力してください。')
    if (seen.has(en.toLowerCase())) throw Error('「' + en + '」はすでに登録されています。')
    seen.add(en.toLowerCase())
    return { en, ja }
  })
  terms.sort((a, b) => (a.en.toLowerCase() < b.en.toLowerCase() ? -1 : 1))
  return {
    polite: raw?.polite === true,
    terms,
    asr: raw?.asr === 'turbo' ? 'turbo' : 'small',
    update: raw?.update !== false,
  }
}
// One pattern with the longest terms first, so "C++" wins over "C" at the same place.
export function finder(terms: Term[]) {
  const list = [...terms].sort((a, b) => b.en.length - a.en.length)
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')
  const re = new RegExp(
    '(?<![\\p{L}\\p{N}])(?:' +
      list.map((t) => '(' + esc(t.en) + ')').join('|') +
      ")(?:e?s|['’]s)?(?![\\p{L}\\p{N}])",
    'giu',
  )
  return (en: string) => {
    const found: Term[] = []
    if (list.length)
      for (const m of en.matchAll(re)) {
        const t = list[m.findIndex((g, i) => i > 0 && g !== undefined) - 1]
        if (!found.includes(t)) found.push(t)
      }
    return found.slice(0, 6)
  }
}
const fold = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
export const bare = (c: Cue) => !!c.en.trim() && !c.ja.trim()
export const stateOf = (
  p: Pick<Project, 'phase' | 'audio' | 'error' | 'exported'>,
  untranslated = 0,
): State => {
  if (p.phase === 'done') return untranslated ? 'heard' : p.exported ? 'exported' : 'ready'
  if (p.error) return 'failed'
  if (p.phase !== 'empty') return 'partial'
  return p.audio ? 'new' : 'silent'
}
// Videos that still have automatic work left.
export const pending = (p: Pick<Project, 'phase' | 'audio'>) =>
  p.phase !== 'done' && (p.audio || p.phase === 'translate')
export const toEntry = (p: Project, folder: string, bytes: number): Entry => ({
  key: p.key,
  name: p.name,
  duration: p.duration,
  phase: p.phase,
  until: p.until,
  audio: p.audio,
  asr: p.asr === 'turbo' ? 'turbo' : 'small', // Older projects have no value.
  folder,
  bytes,
  count: p.cues.length,
  blank: p.cues.filter((c) => !c.ja.trim()).length,
  bare: p.cues.filter(bare).length,
  state: stateOf(p, p.cues.filter(bare).length),
  error: p.error || '',
})
const order = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' })
export const natural = (a: string, b: string) => order.compare(a, b)
export const byName = (a: Entry, b: Entry) =>
  natural(a.folder, b.folder) || natural(a.name, b.name) || (a.key < b.key ? -1 : 1)
export const found = (e: Pick<Entry, 'name' | 'folder'>, query: string) =>
  [e.name, e.folder].some((s) => fold(s).includes(fold(query)))
export const remaining = (elapsed: number, done: number, left: number) =>
  elapsed < 60000 || done < 60000 ? 0 : Math.round((elapsed / done) * left)
export function about(ms: number) {
  const min = Math.ceil(ms / 60000)
  if (min <= 1) return 'まもなく'
  if (min < 10) return `約${min}分`
  return min < 90 ? `約${Math.round(min / 10) * 10}分` : `約${Math.round(min / 30) / 2}時間`
}
// Compare without the trailing hiragana: リリースする also covers リリースします and リリースした.
export function unused(ja: string, terms: Term[]) {
  const text = fold(ja)
  return terms.filter((t) => {
    const stem = t.ja.replace(/[\u3041-\u3096]+$/, '')
    return !text.includes(fold([...stem].length > 1 ? stem : [...t.ja].slice(0, -1).join('') || t.ja))
  })
}

// Translating with an outside AI: sheets() writes the text to hand over, fill() reads the answer.
export type Sheets = { folder: string; parts: number; movies: number; lines: number }
export type Fill = {
  cues: Cue[]
  filled: number
  kept: number // Lines left alone because they already have a translation.
  unknown: number // Rows that match no line of this video.
  joined: number // Rows whose translation was broken over several lines.
  cut: boolean // The answer stopped early, so its last row was not used.
  left: number // Lines still without a translation.
  lost: string[] // Files that could not be used.
}
export type Taken = Pick<Fill, 'filled' | 'kept' | 'unknown' | 'left' | 'lost'> & { movies: number }
export type Reply = { name: string; text: string }
export const share = 150 // Lines in one sheet, so that the answer fits in one chat message.
const flat = (s: string) => s.trim().replace(/\s+/g, ' ')
// Ties a row to one English line of one video. FNV-1a: it notices changes, it is not for security.
export function mark(key: string, en: string) {
  let h = 0x811c9dc5
  for (const ch of key + '\n' + flat(en)) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193)
  return ((h ^ (h >>> 15)) >>> 0).toString(36).padStart(3, '0').slice(-3)
}
// Japanese characters that can be read in time. Same limits as the 要確認 list.
export const room = (c: Cue) => clamp(Math.floor(((c.end - c.start) / 1000) * 9), 8, 48)
export function sheets(key: string, cues: Cue[], prefs: Pick<Prefs, 'polite' | 'terms'>, size = share) {
  const find = finder(prefs.terms),
    todo = cues.flatMap((c, i) => (bare(c) ? [i] : [])),
    list: string[] = []
  for (let from = 0; from < todo.length; from += size) {
    const part = todo.slice(from, from + size),
      terms = new Set(part.flatMap((i) => find(cues[i].en)))
    list.push(
      [
        'あなたは英語の動画字幕を自然な日本語に訳すプロの翻訳者です。下の【字幕】を日本語に訳してください。',
        '',
        '【出力の形式】',
        '・1行に1つ、行頭の [ ] をそのまま写し、続けて訳文だけを書きます。　例: [0-000] これは例です。',
        `・字幕は全部で${part.length}行です。行をまとめたり、分けたり、飛ばしたり、順番を変えたりしないでください。`,
        '・訳文の途中で改行しないでください。時刻・秒数・文字数・英語は書きません。',
        '・全体を1つのコードブロックに入れ、前置き・説明・注釈は書かないでください。',
        '・最後の字幕の次の行に [end] とだけ書きます。',
        '',
        '【訳し方】',
        '・英語の意味、否定、話者の立場、数字、固有名詞を正確に保ちます。',
        '・1つの文が複数の行に分かれていることがあります。前後と自然につながるように訳し、行の区切りは変えません。',
        '・各行の「○字」は、表示時間内に読める長さの目安です。なるべく収まるように簡潔にします。',
        ...(prefs.polite ? ['・文末は「です・ます」調で統一します。'] : []),
        ...(terms.size
          ? [
              '・次の用語が出てきたら、指定の訳語を使います。',
              ...[...terms].map((t) => `　${t.en} → ${t.ja}`),
            ]
          : []),
        '',
        '【字幕】 [番号-記号] 開始時刻 表示時間 文字数の目安 | 英語',
        ...part.map((i) => {
          const c = cues[i],
            seconds = ((c.end - c.start) / 1000).toFixed(1)
          return `[${i + 1}-${mark(key, c.en)}] ${clock(c.start, 0, true)} ${seconds}秒 ${room(c)}字 | ${flat(c.en)}`
        }),
        '',
      ].join('\n'),
    )
  }
  return list
}
type Row = { n: number; mark: string; ja: string; echo: boolean }
const tag = '[\\[［]\\s*(?:\\d{1,6}\\s*[-‐–−]\\s*[0-9a-z]{3}|end)\\s*[\\]］]'
export function readReply(raw: string) {
  const rows: Row[] = []
  let joined = 0,
    ended = false,
    open: Row | undefined, // The row that a following line without a number may belong to.
    closed = false,
    extra: string[] = []
  // Copying from a rendered chat can lose the line breaks, so every tag starts a new line.
  const lines = raw.replace(new RegExp('(?=' + tag + ')', 'gi'), '\n').split(/\r\n?|\n/)
  for (const [at, line] of lines.entries()) {
    const m = line.match(/^[\[［]\s*(?:(\d+)\s*[-‐–−]\s*([0-9a-z]{3})|end)\s*[\]］][\s:：*]*(.*)$/i)
    if (!m) {
      const text = line.replace(/^[\s>*・-]+|[\s*`]+$/g, '')
      if (/^\s*```/.test(line)) closed = true
      else if (text && open && !closed) extra.push(text)
      // The break before a tag may be the one added above, so only a real blank line ends the row.
      else if (!line && lines[at + 1] !== undefined && !/^[\[［]/.test(lines[at + 1])) closed = true
      continue
    }
    // Text after the last row is a closing remark. Between two rows it is the rest of a translation.
    if (open && extra.length && m[1]) {
      open.ja = flat(open.ja + ' ' + extra.join(' '))
      joined++
    }
    extra = []
    closed = false
    open = undefined
    ended = !m[1]
    if (!+(m[1] || 0)) continue
    const said = m[3].replace(/^\d+:\d\d(?::\d\d)?\s+[\d.]+秒\s+\d+字\s*[|｜]\s*/, '')
    open = { n: +m[1], mark: m[2].toLowerCase(), ja: flat(said.replace(/[\s*`]+$/, '')), echo: said !== m[3] }
    rows.push(open)
  }
  return { rows, joined, ended }
}
function spots(key: string, cues: Cue[]) {
  const map = new Map<string, number[]>()
  for (const [i, c] of cues.entries()) {
    if (!c.en.trim()) continue
    const k = mark(key, c.en)
    map.set(k, [...(map.get(k) || []), i])
  }
  return map
}
export const sheetOnly = 'これは翻訳用の文章です。AIの返答をコピーしてから取り込んでください。'
// Only empty lines are filled. English, times and positions never change.
export function fill(key: string, cues: Cue[], raw: string): Fill {
  const { rows, joined, ended } = readReply(raw),
    where = spots(key, cues),
    cut = !ended && rows.length > 1
  if (!rows.length)
    throw Error('取り込める行がありません。返答の各行が [番号-記号] で始まっているか確認してください。')
  const picks = new Map<number, string>()
  let known = 0,
    source = 0
  for (const [at, r] of rows.entries()) {
    const list = where.get(r.mark)
    if (!list) continue
    known++
    // With equal English lines, the nearest number wins. A later row for the same line replaces it.
    const i = list.reduce((a, b) => (Math.abs(b + 1 - r.n) < Math.abs(a + 1 - r.n) ? b : a))
    if (r.echo && r.ja === flat(cues[i].en)) source++
    else if (r.ja && !(cut && at === rows.length - 1)) picks.set(i, r.ja.slice(0, 4000))
  }
  if (known * 2 < rows.length)
    throw Error(
      'この動画の字幕と合いません。別の動画の返答か、書き出したあとに英語を大きく変えた可能性があります。もう一度書き出してください。',
    )
  if (source && !picks.size) throw Error(sheetOnly)
  let filled = 0
  const next = cues.map((c, i) => {
    const text = picks.get(i)
    if (!text || c.ja.trim()) return c
    filled++
    return { ...c, ja: text }
  })
  return {
    cues: next,
    filled,
    kept: picks.size - filled,
    unknown: rows.length - known,
    joined,
    cut,
    left: next.filter(bare).length,
    lost: [],
  }
}
// Several answers for one video. Sheets saved in the same folder are skipped without a word.
export function fillAll(key: string, cues: Cue[], list: Reply[]): Fill {
  const sum: Fill = { cues, filled: 0, kept: 0, unknown: 0, joined: 0, cut: false, left: 0, lost: [] }
  let used = 0,
    first: unknown
  for (const { name, text } of list)
    try {
      const r = fill(key, sum.cues, text)
      used++
      sum.cues = r.cues
      sum.cut ||= r.cut
      for (const k of ['filled', 'kept', 'unknown', 'joined'] as const) sum[k] += r[k]
    } catch (e: any) {
      first ??= e
      if (e.message !== sheetOnly) sum.lost.push(name)
    }
  if (!used) throw first || Error('取り込めるファイルがありません。')
  sum.left = sum.cues.filter(bare).length
  return sum
}
// The video whose lines an answer belongs to. Marks include the video, so names do not matter.
export function matcher(list: Pick<Project, 'key' | 'cues'>[]) {
  const all = list.map((p) => ({ key: p.key, where: spots(p.key, p.cues) }))
  return (text: string) => {
    const { rows } = readReply(text)
    let best = '',
      most = 0
    for (const { key, where } of all) {
      const n = rows.filter((r) => where.has(r.mark)).length
      if (n > most) [best, most] = [key, n]
    }
    return most * 2 >= rows.length ? best : ''
  }
}
