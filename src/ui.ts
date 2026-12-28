import {
  createIcons,
  Video,
  FolderOpen,
  ShieldCheck,
  ChevronRight,
  Undo2,
  Redo2,
  CircleQuestionMark,
  Upload,
  Play,
  Pause,
  Volume2,
  VolumeX,
  SkipBack,
  SkipForward,
  Maximize,
  Captions,
  Repeat1,
  Scissors,
  Combine,
  Trash2,
  Languages,
  Move,
  ArrowRight,
  Sparkles,
  SlidersHorizontal,
  Search,
  CircleAlert,
  Plus,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  Film,
  FileText,
  FolderDown,
  Save,
  Check,
  Settings,
  Copy,
  ClipboardPaste,
} from 'lucide'
import {
  findCue,
  layout,
  clock,
  parseClock,
  mergeSrt,
  clamp,
  defaults,
  validate,
  asrOpen,
  cleanPrefs,
  finder,
  unused,
  type View,
  type Edit,
  type Cue,
  type Point,
  type Asr,
  type Progress,
  type Output,
  type Style,
  type Models,
  type Prefs,
  type Term,
  type ModelInfo,
  type Entry,
  type Library,
  type Batch,
  type Update,
  type Picked,
  type Added,
  type State,
  type Fill,
  type Taken,
  bare,
  share,
  pending,
  found,
  about,
} from './subtitles'
import type { Api } from './preload'
declare global {
  interface Window {
    studio: Api
  }
}
const api = window.studio
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const input = (id: string) => $<HTMLInputElement>(id)
const button = (id: string) => $<HTMLButtonElement>(id)
const show = (id: string, on: boolean) => {
  $(id).hidden = !on
}
const label = (id: string, v: string) => {
  $(id).textContent = v
}
const on = (id: string, fn: () => any) => {
  $(id).onclick = () => {
    Promise.resolve().then(fn).catch(fail)
  }
}
const icons = {
  Video,
  FolderOpen,
  ShieldCheck,
  ChevronRight,
  Undo2,
  Redo2,
  CircleHelp: CircleQuestionMark,
  Upload,
  Play,
  Pause,
  Volume2,
  VolumeX,
  SkipBack,
  SkipForward,
  Maximize,
  Captions,
  Repeat1,
  Scissors,
  Combine,
  Trash2,
  Languages,
  Move,
  ArrowRight,
  Sparkles,
  SlidersHorizontal,
  Search,
  CircleAlert,
  Plus,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  Film,
  FileText,
  FolderDown,
  Save,
  Check,
  Settings,
  Copy,
  ClipboardPaste,
}
function drawIcons(root: HTMLElement | Document = document) {
  createIcons({ icons, root })
}
const icon = (name: string) => `<i data-lucide="${name}"></i>`
const setBtn = (id: string, ico: string, text = '') => {
  $(id).innerHTML = icon(ico)
  $(id).append(text)
  drawIcons($(id))
}
const plain = (txt: string) => {
  const el = document.createElement('span')
  el.textContent = txt
  return el.innerHTML
}
const bytes = (n: number) => (n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : Math.round(n / 1e6) + ' MB')
const modal = $<HTMLDialogElement>('modal'),
  content = $('content'),
  video = $<HTMLVideoElement>('video')
const ja = $<HTMLTextAreaElement>('japanese'),
  en = $<HTMLTextAreaElement>('english')
const cap = $('caption')
let p: View,
  sel = -1,
  selectedOnly = true,
  filter = false,
  repeat = false,
  running = false,
  dirty = false
let asrChoice: Asr = 'small',
  timer = 0,
  saver = 0,
  typing = '',
  lastEdit = 0,
  drag: { dx: number; dy: number } | null = null
type Snap = Edit & { sel: number }
let past: Snap[] = [],
  future: Snap[] = [],
  items: HTMLButtonElement[] = [],
  pendingFocus = -1
const cue = () => p?.cues[sel]
let prefs: Prefs = { polite: false, terms: [], asr: 'small', update: true },
  find = finder([])
const hits = new Map<string, Term[]>()
function usePrefs(next: Prefs) {
  prefs = next
  homeAsr = next.asr
  find = finder(next.terms)
  hits.clear()
  if (!p) return
  label('download', downloadInfo(p.phase !== 'translate'))
  if (p.phase !== 'done' || $('editor').hidden) return
  const y = $('list').scrollTop
  renderList()
  $('list').scrollTop = y
  details()
}
// Terms registered for this line whose Japanese does not appear in the translation.
function lost(c: Cue) {
  if (!prefs.terms.length || !c.en || !c.ja.trim()) return []
  let found = hits.get(c.en)
  if (!found) {
    if (hits.size > 5000) hits.clear()
    hits.set(c.en, (found = find(c.en)))
  }
  return found.length ? unused(c.ja, found) : []
}
const ms = () => Math.round((video.currentTime || 0) * 1000)
function notice(msg: string) {
  label('toast', msg)
  show('toast', true)
  clearTimeout(timer)
  timer = window.setTimeout(() => show('toast', false), 3500)
}
function dismiss() {
  if (!running) modal.close()
}
function dialog(title: string, body: string, actions: [string, () => any, string?][] = []) {
  content.innerHTML = `<h2 id="mTitle">${plain(title)}</h2>${body}<div class="buttons" id="mActions"></div>`
  for (const [text, fn, kind] of actions) {
    const b = document.createElement('button')
    b.textContent = text
    b.className = kind || 'secondary'
    b.onclick = () => {
      if (!running) modal.close()
      Promise.resolve().then(fn).catch(fail)
    }
    $('mActions').append(b)
  }
  drawIcons(content)
  if (!modal.open) modal.showModal()
}
const reason = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
function fail(e: unknown) {
  const why = reason(e)
  if (why === '処理を中止しました。') {
    notice(why)
    return
  }
  dialog('処理を完了できませんでした', `<p>${plain(why)}</p>`, [['閉じる', dismiss]])
}
modal.oncancel = (e) => {
  if (running) e.preventDefault()
}
function progress(v: Progress) {
  if (!running || !$('mProgress')) return
  label('mStage', v.stage)
  label('mDetail', v.detail)
  const ratio = clamp(v.fraction, 0, 1)
  label('percent', Math.floor(ratio * 100) + '%')
  $<HTMLProgressElement>('mProgress').value = ratio
}
api.progress(progress)
async function work<T>(title: string, fn: () => Promise<T>, refresh = false) {
  if (running) throw Error('実行中です。')
  if (busy)
    throw Error('まとめて処理している間は使えません。ホームで「停止」を押すか、終わってからお試しください。')
  flush()
  video.pause()
  running = true
  dialog(
    title,
    '<b id="percent"></b><strong id="mStage">準備中</strong><progress id="mProgress" max="1" value="0"></progress><p id="mDetail"></p><small>処理中はMacの電源を接続し、画面を閉じずにお待ちください。</small>',
    [
      [
        '中止',
        () => {
          const b = $('mActions').firstElementChild as HTMLButtonElement
          b.disabled = true
          b.textContent = '中止しています…'
          return api.cancel()
        },
      ],
    ],
  )
  try {
    return await fn()
  } catch (e) {
    if (refresh) {
      const data = await api.view()
      setProject(data, false)
    }
    throw e
  } finally {
    running = false
    modal.close()
  }
}
async function home() {
  if (running) return
  flush()
  video.pause()
  video.removeAttribute('src')
  video.load()
  show('home', true)
  show('homeHead', true)
  for (const id of ['editor', 'editHead', 'crumb', 'export']) show(id, false)
  document.title = 'Unuhi'
  drawBatch()
  await refresh()
  rowOf(lastKey)?.scrollIntoView({ block: 'center' })
}
let lib: Library = { items: [], missing: { small: 0, turbo: 0, qwen: 0 }, waiting: [] }
let busy: Batch | null = null,
  launching = false,
  stopping = false,
  outcome = '', // How the last batch ended. Stays on the bar, since nobody may be watching when it does.
  lastKey = '',
  tabNow = '',
  homeAsr: Asr = 'small',
  homeLocal = true // Translate on this Mac right after the transcription.
const chosen = new Set<string>()
const tabNames = {
  '': 'すべて',
  todo: '未作成',
  heard: '翻訳待ち',
  ready: '作成済み',
  exported: '書き出し済み',
  failed: '失敗',
}
const stateNames: Record<State, string> = {
  new: '未作成',
  silent: '音声なし',
  partial: '途中',
  heard: '翻訳待ち',
  ready: '作成済み',
  exported: '書き出し済み',
  failed: '失敗',
}
const batchTitle = (b: Batch) =>
  ({ make: '字幕を作成中', hear: '文字起こし中', export: '書き出し中' })[b.kind]
const group = (e: Entry) => (['new', 'silent', 'partial'].includes(e.state) ? 'todo' : e.state)
const shown = () =>
  lib.items.filter((e) => (!tabNow || group(e) === tabNow) && found(e, input('libQuery').value))
const rowOf = (key: string) => (key ? $('rows').querySelector<HTMLElement>(`[data-key="${key}"]`) : null)
function span(ms: number) {
  const min = Math.max(1, Math.round(ms / 60000)),
    h = Math.floor(min / 60)
  return (h ? h + '時間' : '') + (min % 60 || !h ? (min % 60) + '分' : '')
}
async function refresh() {
  lib = await api.library()
  const keys = new Set(lib.items.map((e) => e.key))
  for (const k of chosen) if (!keys.has(k)) chosen.delete(k)
  show('hero', !lib.items.length)
  show('library', !!lib.items.length)
  if (lib.items.length) drawLibrary()
}
function stateLabel(e: Entry): [string, string] {
  if (busy?.key === e.key) return ['now', `処理中 ${Math.floor(busy.fraction * 100)}%`]
  if (busy && lib.waiting.includes(e.key)) return ['wait', '待機中']
  return [e.state, stateNames[e.state]]
}
function drawLibrary() {
  label('libCount', lib.items.length + '本')
  const sizes: Record<string, number> = {
    '': lib.items.length,
    todo: 0,
    heard: 0,
    ready: 0,
    exported: 0,
    failed: 0,
  }
  for (const e of lib.items) sizes[group(e)]++
  if (!sizes[tabNow]) tabNow = ''
  $('libTabs').innerHTML = Object.entries(tabNames)
    .filter(([id]) => !['failed', 'heard'].includes(id) || sizes[id])
    .map(
      ([id, name]) =>
        `<button data-tab="${id}" class="${id === tabNow ? 'active' : ''}" ${sizes[id] ? '' : 'disabled'}>${name} <small>${sizes[id]}</small></button>`,
    )
    .join('')
  const box = $('rows'),
    top = box.scrollTop,
    focused = document.activeElement?.closest<HTMLElement>('.lib')?.dataset.key
  box.innerHTML =
    shown()
      .map((e) => {
        const [kind, text] = stateLabel(e)
        const note =
          e.state === 'failed'
            ? plain(e.error)
            : plain(e.folder) +
              (e.count ? ` ・ 字幕 ${e.count}件` : '') +
              (e.phase === 'done' && e.blank && e.blank < e.count ? ` ・ 空欄 ${e.blank}件` : '')
        const name = plain(e.name)
        return (
          `<div class="lib${e.key === lastKey ? ' last' : ''}" data-key="${e.key}"><label><input type="checkbox" ${chosen.has(e.key) ? 'checked' : ''} /></label>` +
          `<button class="name"><b>${name}</b><small>${note}</small></button><span>${clock(e.duration, 0, true)}</span><span class="st ${kind}">${text}</span></div>`
        )
      })
      .join('') || '<p class="empty">該当する動画はありません。</p>'
  // Tooltips and labels are set as properties, because plain() leaves quotation marks as they are.
  for (const row of box.querySelectorAll<HTMLElement>('.lib')) {
    const e = lib.items.find((x) => x.key === row.dataset.key)!
    row.querySelector<HTMLElement>('.name')!.title = e.name + (e.error ? '\n' + e.error : '')
    row.querySelector('input')!.ariaLabel = e.name + 'を選択'
  }
  box.scrollTop = top
  if (focused) rowOf(focused)?.querySelector<HTMLElement>('.name')?.focus({ preventScroll: true })
  drawPicks()
}
// Everything that depends on the check marks, without rebuilding the rows.
function drawPicks() {
  const list = shown(),
    n = list.filter((e) => chosen.has(e.key)).length,
    all = input('pickAll')
  all.checked = !!n && n === list.length
  all.indeterminate = !!n && n < list.length
  all.disabled = !list.length
  drawBar()
}
function barButton(text: string, fn: () => any, kind = 'secondary', enabled = true) {
  const b = document.createElement('button')
  b.textContent = text
  b.className = kind
  b.disabled = !enabled
  b.onclick = () => {
    Promise.resolve().then(fn).catch(fail)
  }
  $('libBar').append(b)
  return b
}
function drawBar() {
  const bar = $('libBar')
  $('library').classList.toggle('busy', !!busy)
  button('addMovies').disabled = !!busy
  show('libHint', !busy)
  if (busy) {
    if (!$('barTitle')) {
      bar.innerHTML =
        '<div class="grow"><div class="barHead"><b id="barTitle"></b><small id="barLeft"></small></div><progress id="barProgress" max="1"></progress><small id="barDetail"></small></div>'
      barButton('停止', () => {
        stopping = true
        drawBar()
        return api.cancel()
      }).id = 'barStop'
    }
    const b = busy
    label('barTitle', b.key ? `${batchTitle(b)}　${b.index + 1} / ${b.total}本` : '準備中')
    label(
      'barLeft',
      (b.key ? (b.left ? (b.left > 60000 ? '残り ' : '') + about(b.left) : '残り時間を計算中') : '') +
        (b.failed ? `　・　失敗 ${b.failed}本` : ''),
    )
    label('barDetail', (b.name ? b.name + '　・　' : '') + b.stage)
    $<HTMLProgressElement>('barProgress').value = b.key ? (b.index + b.fraction) / b.total : b.fraction
    button('barStop').disabled = stopping
    label('barStop', stopping ? '停止しています…' : '停止')
    return
  }
  bar.innerHTML = '<div class="grow"><b id="barText"></b><small id="barNote"></small></div>'
  const picks = lib.items.filter((e) => chosen.has(e.key))
  if (!picks.length) {
    // Failed videos would most likely fail again, so they run only when picked.
    const todo = lib.items.filter((e) => pending(e) && e.state !== 'failed')
    const waiting = lib.items.filter((e) => e.state === 'heard')
    const counts = [
      todo.length && `未作成の動画が${todo.length}本`,
      waiting.length && `翻訳待ちの動画が${waiting.length}本`,
    ].filter(Boolean)
    label('barText', outcome || (counts.length ? counts.join('、') + 'あります。' : ''))
    label('barNote', '動画にチェックを入れると、選んだ動画だけをまとめて作成・書き出し・削除できます。')
    if (waiting.length) barButton('外部のAIで翻訳', () => outsideMenu(waiting))
    if (todo.length) barButton(`${todo.length}本の字幕を作成`, () => makeMenu(todo), 'primary')
    return
  }
  const visible = new Set(shown()),
    hidden = picks.filter((e) => !visible.has(e)).length,
    todo = picks.filter((e) => pending(e) || (e.phase === 'done' && e.bare)),
    waiting = picks.filter((e) => e.phase === 'done' && e.bare),
    done = picks.filter((e) => e.phase === 'done' && e.count)
  label('barText', picks.length + '本を選択中')
  label('barNote', hidden ? `うち${hidden}本は、いまの絞り込みでは表示されていません。` : '')
  barButton(
    '選択を解除',
    () => {
      chosen.clear()
      drawLibrary()
    },
    'link',
  )
  barButton('一覧から削除', () => removeMenu(picks))
  if (waiting.length) barButton('外部のAIで翻訳', () => outsideMenu(waiting))
  barButton(`書き出す（${done.length}本）`, () => exportAllMenu(picks), 'secondary', !!done.length)
  barButton(`字幕を作成（${todo.length}本）`, () => makeMenu(todo), 'primary', !!todo.length)
}
function drawBatch() {
  const editing = !$('editor').hidden
  show('batchChip', !!busy && editing)
  if (!busy) return
  label(
    'batchChip',
    busy.key ? `${batchTitle(busy)} ${busy.index + 1} / ${busy.total}` : batchTitle(busy) + '（準備中）',
  )
  if (editing) return
  drawBar()
  const st = rowOf(busy.key)?.querySelector('.st')
  if (st) {
    st.className = 'st now'
    st.textContent = `処理中 ${Math.floor(busy.fraction * 100)}%`
  }
}
api.batch((b) => {
  const moved = busy?.key !== b?.key || !b !== !busy
  busy = b
  if (!b) stopping = false
  drawBatch()
  if (moved && !$('home').hidden) refresh().catch(fail)
})
// Reports at the end of a long run must not replace a dialog the user has open meanwhile.
function report(title: string, text: string, actions: [string, () => any, string?][] = []) {
  if (modal.open) notice(title)
  else dialog(title, `<p>${plain(text)}</p>`, [['閉じる', dismiss], ...actions])
}
async function batchRun<T>(fn: () => Promise<T>) {
  if (busy || launching) return
  launching = true
  outcome = ''
  chosen.clear()
  try {
    return await fn()
  } catch (e) {
    report('処理を完了できませんでした', reason(e))
  } finally {
    launching = false
    if (!$('home').hidden) await refresh()
  }
}
const fullText = 'ディスクの空き容量がなくなったため、処理を止めました。空きを増やしてから続けてください。'
function makeMenu(list: Entry[]) {
  const hear = list.filter((e) => e.phase === 'empty' || e.phase === 'listen'),
    open = list.some(asrOpen),
    local = () => homeLocal || !hear.length
  dialog(
    '字幕をまとめて作成',
    '<p id="makeLead"></p>' +
      (open
        ? '<h3>文字起こし</h3><div class="switch"><button data-ear="small">標準</button><button data-ear="turbo">高精度</button></div>'
        : '') +
      (hear.length
        ? '<h3>翻訳</h3><div class="switch"><button data-local="1">このMacで翻訳</button><button data-local="">あとで外部のAIで</button></div>'
        : '') +
      '<small id="makeInfo"></small>' +
      '<p>時間がかかるので、Macを電源につなぎ、画面を閉じずにお待ちください。途中で止めても続きから再開できます。作成が終わった動画は、残りの処理中でも開いて編集できます。</p>',
    [
      ['戻る', dismiss],
      [
        '作成を始める',
        () =>
          makeAll(
            (local() ? list : hear).map((e) => e.key),
            local(),
          ),
        'primary',
      ],
    ],
  )
  const draw = () => {
    for (const b of content.querySelectorAll<HTMLElement>('[data-ear]'))
      b.classList.toggle('active', b.dataset.ear === homeAsr)
    for (const b of content.querySelectorAll<HTMLElement>('[data-local]'))
      b.classList.toggle('active', !!b.dataset.local === homeLocal)
    const go = local() ? list : hear,
      total = span(go.reduce((n, e) => n + e.duration, 0))
    label(
      'makeLead',
      `${go.length}本（合計 ${total}）の${local() ? '字幕を、一覧の順に作成します。' : '英語を、一覧の順に文字起こしします。'}`,
    )
    const need = new Set(hear.map((e) => (asrOpen(e) ? homeAsr : e.asr)))
    const n = [...need].reduce((n, k) => n + lib.missing[k], local() ? lib.missing.qwen : 0)
    label(
      'makeInfo',
      [
        open && homeAsr === 'turbo' && '高精度は標準より時間がかかります。',
        n && `最初に約${bytes(n)}のモデルをダウンロードします。`,
        local() ? extras() : '終わったら「外部のAIで翻訳」で、渡す文章の書き出しと訳の取り込みを行います。',
      ]
        .filter(Boolean)
        .join('\n'),
    )
  }
  for (const b of content.querySelectorAll<HTMLElement>('[data-ear]'))
    b.onclick = () => {
      homeAsr = b.dataset.ear as Asr
      draw()
    }
  for (const b of content.querySelectorAll<HTMLElement>('[data-local]'))
    b.onclick = () => {
      homeLocal = !!b.dataset.local
      draw()
    }
  draw()
}
async function makeAll(keys: string[], local: boolean) {
  prefs.asr = homeAsr
  const r = await batchRun(async () => {
    const r = await api.make(keys, homeAsr, local)
    outcome =
      (r.stopped ? '停止しました。' : '') +
      (r.done ? `${r.done}本${local ? 'の字幕を作成' : 'を文字起こし'}しました。` : '') +
      (r.failed ? `${r.failed}本は失敗しました。「失敗」で理由を確認できます。` : '')
    return r
  })
  if (r?.full) report('空き容量が足りません', fullText)
  else if (r && $('home').hidden) notice(outcome)
}
function exportAllMenu(list: Entry[]) {
  const options = formatList(true)
  dialog('まとめて書き出し', '<p id="exportInfo"></p>' + options + '<p id="exportSize"></p>', [
    ['戻る', dismiss],
    [
      '保存先を選択',
      async () => {
        const formats = pickedFormats()
        if (!formats.length || !ready(formats).length) {
          notice(formats.length ? '書き出せる動画がありません。' : '出力する形式を選んでください。')
          return
        }
        const keys = list.map((e) => e.key)
        const r = await batchRun(() => api.exportAll(keys, formats))
        if (!r) return
        if (r.done)
          outcome = `${r.done}本を書き出しました。` + (r.failed ? `${r.failed}本は失敗しました。` : '')
        if (!$('home').hidden) drawPicks()
        const more = r.notes.length > 8 ? `\nほか${r.notes.length - 8}本` : ''
        report(
          r.full ? '空き容量が足りません' : r.stopped ? '書き出しを停止しました' : '書き出しが完了しました',
          (r.full ? fullText + '\n' : '') +
            `${r.done}本を書き出しました。` +
            (r.notes.length ? '\n\n書き出せなかった動画\n' + r.notes.slice(0, 8).join('\n') + more : '') +
            '\n\n' +
            r.folder,
          [['Finderで表示', () => api.showFolder(), 'primary']],
        )
      },
      'primary',
    ],
  ])
  const ready = (formats: Output[]) =>
    list.filter((e) => e.phase === 'done' && e.count && (!e.blank || formats.every((f) => f === 'en')))
  const draw = () => {
    const formats = pickedFormats(),
      go = ready(formats),
      bare = list.filter((e) => e.phase !== 'done' || !e.count).length,
      blank = list.length - bare - go.length
    const skip = [bare && `字幕がまだない動画${bare}本`, blank && `日本語が空欄の動画${blank}本`]
      .filter(Boolean)
      .join('、')
    label(
      'exportInfo',
      `選んだ${list.length}本のうち${go.length}本を書き出します。` + (skip && `\n${skip}は書き出しません。`),
    )
    label(
      'exportSize',
      (formats.includes('mp4')
        ? `MP4は合計で約${bytes(go.reduce((n, e) => n + e.bytes, 0))}になります。`
        : '') +
        '選んだ場所に新しいフォルダを1つ作り、すべてのファイルを保存します。元の動画はそのまま残ります。',
    )
  }
  for (const el of content.querySelectorAll<HTMLInputElement>('[name="format"]')) el.onchange = draw
  draw()
}
const privacy =
  '<p>Unuhiが字幕を外部に送信することはありません。文章を渡した先のサービスには、英語の字幕・表示時間・単語帳の該当する語が渡ります。動画と音声は含まれません。渡す先の利用条件をご確認ください。</p>'
const menuItem = (id: string, ico: string, title: string, desc: string) =>
  `<button class="menuitem" id="${id}">${icon(ico)}<span>${title}<small>${desc}</small></span></button>`
const oddRows = (r: Pick<Fill, 'kept' | 'unknown'>) =>
  (r.kept ? `すでに訳がある${r.kept}件は変えていません。` : '') +
  (r.unknown ? `照合できない行が${r.unknown}件ありました。` : '')
function outsideMenu(list: Entry[]) {
  const lines = list.reduce((n, e) => n + e.bare, 0),
    parts = list.reduce((n, e) => n + Math.ceil(e.bare / share), 0)
  dialog(
    '外部のAIで翻訳',
    '<p>ChatGPT・Claude・Geminiなどに渡す文章をファイルに書き出し、返ってきた訳を取り込みます。</p>' +
      menuItem(
        'sheetAll',
        'folder-down',
        '1　翻訳用のファイルを書き出す',
        `${list.length}本・訳のない字幕 ${lines}件を、${parts}個のファイルにします（1個は${share}件まで）。`,
      ) +
      menuItem(
        'replyAll',
        'file-text',
        '2　返答のファイルを取り込む',
        '返答を保存した .txt か、その入ったフォルダを選びます。どの動画の訳かは自動で見分けます。',
      ) +
      privacy,
    [['閉じる', dismiss]],
  )
  on('sheetAll', async () => {
    const r = await work('翻訳用のファイルを書き出し', () => api.sheetAll(list.map((e) => e.key)))
    if (!r) return
    dialog(
      '翻訳用のファイルを書き出しました',
      `<p>${r.movies}本・${r.parts}個のファイルです。\n1個ずつ内容をAIに渡し、返答をそれぞれテキストファイル（.txt）に保存してください。そのあと「外部のAIで翻訳」の「返答のファイルを取り込む」で選びます。</p><p>${plain(r.folder)}</p>`,
      [
        ['閉じる', dismiss],
        ['Finderで表示', () => api.showFolder(), 'primary'],
      ],
    )
  })
  on('replyAll', async () => {
    let r: Taken | null = null
    try {
      r = await work('翻訳を取り込み', api.replyAll)
    } finally {
      outcome = ''
      await refresh()
    }
    if (!r) return
    const more = r.lost.length > 8 ? `\nほか${r.lost.length - 8}個` : ''
    dialog(
      r.filled ? '翻訳を取り込みました' : '取り込んだ訳はありません',
      `<p>${plain(
        (r.filled ? `${r.movies}本の動画に${r.filled}件を取り込みました。` : '') +
          oddRows(r) +
          (r.left
            ? `\n取り込んだ動画に、訳のない字幕が${r.left}件残っています。もう一度書き出すと、残りだけが入ります。`
            : '') +
          (r.lost.length ? '\n\n取り込めなかったファイル\n' + r.lost.slice(0, 8).join('\n') + more : ''),
      )}</p>`,
      [['閉じる', dismiss, 'primary']],
    )
  })
}
function removeMenu(list: Entry[]) {
  const names = list.slice(0, 5).map((e) => e.name)
  if (list.length > 5) names.push(`ほか${list.length - 5}本`)
  dialog(
    `${list.length}本を一覧から削除しますか？`,
    `<p>${plain(names.join('\n'))}</p><p>自動保存した字幕とプレビューを削除します。元の動画と書き出したファイルは残ります。この操作は取り消せません。</p>`,
    [
      ['戻る', dismiss],
      [
        '一覧から削除',
        async () => {
          await api.remove(list.map((e) => e.key))
          outcome = ''
          await refresh()
        },
        'primary',
      ],
    ],
  )
}
async function take(kind: Picked) {
  if (kind === 'none') return
  if (kind === 'one') return openApp(api.openPicked)
  if (opening || running) return
  let r: Added
  try {
    r = await work('動画を追加', api.addPicked)
  } finally {
    outcome = ''
    tabNow = ''
    input('libQuery').value = ''
    await home()
  }
  const text = `${r.added}本を追加しました。` + (r.known ? `（追加済み ${r.known}本）` : '')
  if (!r.failed.length) return notice(text)
  const more = r.failed.length > 8 ? `\nほか${r.failed.length - 8}件` : ''
  report(
    '追加できなかった項目があります',
    `${text}\n\n読み込めなかった項目\n${r.failed.slice(0, 8).join('\n')}${more}`,
  )
}
$('libTabs').onclick = (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]')
  if (!b) return
  tabNow = b.dataset.tab!
  $('rows').scrollTop = 0
  drawLibrary()
}
input('libQuery').oninput = () => {
  $('rows').scrollTop = 0
  drawLibrary()
}
input('pickAll').onchange = () => {
  for (const e of shown())
    if (input('pickAll').checked) chosen.add(e.key)
    else chosen.delete(e.key)
  drawLibrary()
}
$('rows').onchange = (e) => {
  const box = e.target as HTMLInputElement,
    key = box.closest<HTMLElement>('.lib')!.dataset.key!
  if (box.checked) chosen.add(key)
  else chosen.delete(key)
  drawPicks()
}
$('rows').onclick = (e) => {
  const el = e.target as HTMLElement,
    key = el.closest<HTMLElement>('.lib')?.dataset.key
  if (key && !el.closest('label')) openApp(() => api.previous(key))
}
let opening = false
async function openApp(fn: () => Promise<View | null>) {
  if (opening || running) return
  opening = true
  try {
    flush()
    const data = await fn()
    if (data) setProject(data, true)
  } catch (e) {
    fail(e)
  } finally {
    opening = false
  }
}
function setProject(data: View, reset: boolean) {
  const newSrc = video.getAttribute('src') !== data.media
  p = data
  lastKey = p.key
  asrChoice = p.asr
  if (reset) {
    past = []
    future = []
    selectedOnly = true
    filter = false
    input('query').value = ''
    setLoop(false)
  }
  dirty = false
  typing = ''
  clearTimeout(saver)
  saved()
  show('home', false)
  show('homeHead', false)
  for (const id of ['editor', 'editHead', 'crumb', 'export']) show(id, true)
  drawBatch()
  document.title = p.name + ' – Unuhi'
  label('filename', p.name)
  $('filename').title = p.file
  label('length', clock(p.duration, 0))
  input('seek').max = String(p.duration)
  if (newSrc) {
    pendingFocus = -1
    show('unplayable', false)
    video.src = p.media
    video.load()
    video.playbackRate = parseFloat(input('speed').value)
  }
  button('volume').disabled = !p.audio
  const ready = p.phase === 'done'
  mode(ready)
  resize()
  renderList()
  select(ready && p.cues.length ? 0 : -1, ready)
  if (!ready) setup()
  tab(false)
  drawTime()
  historyState()
}
function mode(ready: boolean) {
  show('generate', !ready)
  show('work', ready)
  show('inputArea', ready && !!cue())
  show('waiting', !ready || !cue())
  button('export').disabled = !ready || !p.cues.length
  button('files').disabled = p.phase === 'translate' || p.phase === 'listen'
}
function extras() {
  const used = [prefs.terms.length && '単語帳', prefs.polite && '丁寧な口調'].filter(Boolean).join('と')
  return used && used + 'を使います。'
}
function downloadInfo(asr: boolean) {
  const n = (asr ? p.missing[asrChoice] : 0) + p.missing.qwen
  const extra = extras()
  return (
    (n
      ? `約${bytes(n)}のモデルをダウンロードします。\n動画・音声・字幕はMac内で処理します。`
      : 'ダウンロード済み。Mac内で処理します。') + (extra && '\n' + extra)
  )
}
const asrText: Record<Asr, string> = {
  small: 'Whisper small.en ・ 190 MB',
  turbo: 'Whisper large-v3-turbo ・ 574 MB ・ 標準より低速',
}
function asrSetup() {
  const open = asrOpen(p)
  show('asr', p.audio && p.phase !== 'translate')
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-asr]')) {
    b.classList.toggle('active', b.dataset.asr === asrChoice)
    b.disabled = !open && b.dataset.asr !== asrChoice
  }
  label('asrInfo', open ? asrText[asrChoice] : '再開時は文字起こしモデルを変更できません。')
}
document.querySelectorAll<HTMLButtonElement>('[data-asr]').forEach(
  (b) =>
    (b.onclick = () => {
      asrChoice = b.dataset.asr as Asr
      asrSetup()
      label('download', downloadInfo(p.phase !== 'translate'))
    }),
)
function setup() {
  asrSetup()
  const resume = p.phase === 'listen' || p.phase === 'translate'
  label('startTitle', resume ? '字幕作成を再開' : p.audio ? '日本語字幕を作成' : '音声のない動画です')
  show('resumeTip', resume || !p.audio)
  label(
    'resumeTip',
    !p.audio
      ? '手動で字幕を入力するか、字幕ファイルを読み込めます。'
      : p.phase === 'translate'
        ? `${p.cues.filter((c) => c.ja).length} / ${p.cues.length} 件の翻訳を保存しました。`
        : `${clock(p.until, 0)} までの英語を保存しました。`,
  )
  for (const id of ['startJob', 'download']) show(id, p.audio || p.phase === 'translate')
  show('importSrt', !resume)
  label(
    'manual',
    resume ? (p.cues.length ? '作成済みの分だけ編集する' : '自動作成をやめる') : '手動で字幕を追加',
  )
  setBtn('startJob', 'sparkles', resume ? '続きから再開' : '字幕を自動作成')
  show('hearOnly', p.audio && p.phase !== 'translate')
  label('download', downloadInfo(p.phase !== 'translate'))
}
async function execute(local = true) {
  if (asrOpen(p)) prefs.asr = homeAsr = asrChoice
  const data = await work(
    local ? '日本語字幕を作成' : '英語を文字起こし',
    () => api.start(asrChoice, local),
    true,
  )
  setProject(data, true)
  notice(
    local
      ? `字幕を${p.cues.length}件作成しました。英語の原文と見比べてご確認ください。`
      : `英語を${p.cues.length}件文字起こししました。「空欄を翻訳」から翻訳できます。`,
  )
}
// Hands the untranslated lines to an outside AI and takes its answer back.
function outside(note = '', folder = false) {
  flush()
  video.pause()
  const left = p.cues.filter(bare).length,
    parts = Math.ceil(left / share),
    done = p.cues.some((c) => c.en.trim() && c.ja.trim())
  dialog(
    '外部のAIで翻訳',
    (note ? '' : '<p>ChatGPT・Claude・Geminiなどに英語の字幕を渡して翻訳し、返答を取り込みます。</p>') +
      '<p id="outNote" role="status"></p>' +
      (left
        ? `<h3>1　翻訳用の文章を渡す <small>訳のない字幕 ${left}件</small></h3><div class="pair"><button class="secondary" id="outCopy">${icon('copy')}${parts > 1 ? `次の${share}件をコピー` : 'コピー'}</button><button class="secondary" id="outFile">${icon('folder-down')}ファイルに保存</button></div>` +
          (parts > 1 ? `<small>${share}件ずつに分けて渡します。残り${parts}回分です。</small>` : '') +
          `<h3>2　返答を取り込む</h3><div class="pair"><button class="secondary" id="outPaste">${icon('clipboard-paste')}コピーした返答を取り込む</button><button class="secondary" id="outOpen">${icon('file-text')}ファイルから取り込む</button></div>` +
          '<small>返答が途中で止まったときも、そのまま取り込めます。残りは次のコピーに入ります。</small>'
        : '<p>訳のない字幕はありません。</p>') +
      (done
        ? '<div><button class="link" id="outClear">いまの日本語を消して、すべて訳し直す</button></div>'
        : '') +
      '<p>単語帳・口調・文字数の目安・表示時間も一緒に渡します。訳は空欄の字幕にだけ入り、英語と時間は変わりません。⌘Zで取り消せます。</p>' +
      privacy,
    [
      ...(folder ? [['Finderで表示', () => api.showFolder()] as [string, () => any]] : []),
      ['閉じる', dismiss],
    ],
  )
  label('outNote', note)
  show('outNote', !!note)
  const step = (id: string, fn: () => Promise<unknown>) => {
    if ($(id)) $(id).onclick = () => void fn().catch((e) => outside(reason(e)))
  }
  const take = async (how: 'paste' | 'file') => {
    const r = await api.reply(how)
    if (!r) return
    if (r.filled)
      change(() => {
        p.cues = r.cues
      })
    outside(
      (r.filled ? `${r.filled}件を取り込みました。` : '取り込んだ訳はありません。') +
        (r.left ? `残り${r.left}件です。` : '') +
        (r.cut ? '返答が途中で終わっていたため、最後の1行は次の回に回しました。' : '') +
        oddRows(r) +
        (r.joined ? `複数行に分かれた訳${r.joined}件を1つにつなげました。` : '') +
        (r.lost.length ? `取り込めなかったファイル: ${r.lost.slice(0, 5).join('、')}` : ''),
    )
  }
  step('outCopy', async () => {
    const r = await api.sheet('copy')
    if (r)
      outside(
        `${r.lines}件をコピーしました。AIのチャットに貼り付けて送信し、返答をコピーしてから「コピーした返答を取り込む」を押してください。`,
      )
  })
  step('outFile', async () => {
    const r = await api.sheet('file')
    if (r) outside(`${r.parts}個のファイルを保存しました。\n${r.folder}`, true)
  })
  step('outPaste', () => take('paste'))
  step('outOpen', () => take('file'))
  if (done)
    $('outClear').onclick = () => {
      const lines = p.cues.filter((c) => c.en.trim() && c.ja.trim())
      dialog(
        'いまの日本語を消しますか？',
        `<p>英語のある字幕${lines.length}件の日本語を空にします。⌘Zで取り消せます。</p>`,
        [
          ['戻る', () => outside()],
          [
            '日本語を消す',
            () => {
              change(() => {
                for (const c of lines) c.ja = ''
              })
              outside('日本語を消しました。')
            },
            'primary',
          ],
        ],
      )
    }
}
function runOptions(line: boolean) {
  if (line && !cue()?.en.trim()) return
  const idx = sel
  video.pause()
  dialog(
    line ? 'この字幕を再翻訳' : '空欄だけ翻訳',
    '<p id="modelInfo"></p><small>' +
      (line
        ? '現在の訳文を置き換えます。取り消しもできます。'
        : '英語がある行だけを翻訳します。入力済みの日本語は残ります。') +
      '</small>',
    [
      ['キャンセル', dismiss],
      ...(line ? [] : [['外部のAIで…', () => outside()] as [string, () => any]]),
      [
        line ? '翻訳する' : 'このMacで翻訳',
        async () => {
          if (!line) return execute()
          const next = await work('この字幕を再翻訳', () => api.redoLine(idx))
          p.missing.qwen = 0
          change(() => {
            p.cues[idx].ja = next
            sel = idx
          })
        },
        'primary',
      ],
    ],
  )
  label('modelInfo', downloadInfo(false))
}
function saved() {
  label('saved', dirty ? '保存中…' : '自動保存済み')
  $('saved').classList.toggle('dirty', dirty)
}
function flush() {
  if (!dirty || !p) return
  clearTimeout(saver)
  const error = api.save(p.key, { cues: p.cues, style: p.style })
  if (error) {
    label('saved', '未保存')
    throw Error('編集を保存できません。\n' + error)
  }
  dirty = false
  saved()
}
function persist() {
  dirty = true
  saved()
  clearTimeout(saver)
  saver = window.setTimeout(() => {
    try {
      flush()
    } catch (e) {
      fail(e)
    }
  }, 320)
}
window.onbeforeunload = (e) => {
  try {
    flush()
  } catch (err) {
    e.preventDefault()
    fail(err)
  }
}
function snapshot(): Snap {
  return structuredClone({ sel, cues: p.cues, style: p.style })
}
function historyState() {
  button('undo').disabled = !past.length
  button('redo').disabled = !future.length
  button('export').disabled = p.phase !== 'done' || !p.cues.length
}
function record(key = '') {
  const time = Date.now()
  if (!key || key !== typing || time - lastEdit > 950) {
    past.push(snapshot())
    if (past.length > Math.min(50, Math.max(5, Math.floor(50000 / (p.cues.length + 1))))) past.shift()
  }
  lastEdit = time
  typing = key
  future = []
  historyState()
}
function replaceAll(edit: Snap) {
  video.pause()
  p.cues = edit.cues
  p.style = edit.style
  p.phase = 'done'
  mode(true)
  renderList()
  select(edit.sel, true)
  historyState()
}
function restore(back: boolean) {
  const list = back ? past : future,
    other = back ? future : past
  if (!list.length) return
  typing = ''
  other.push(snapshot())
  replaceAll(list.pop()!)
  persist()
}
function change(fn: () => void) {
  const prior = snapshot()
  try {
    fn()
    validate(p, p.duration)
  } catch (e) {
    replaceAll(prior)
    notice((e as Error).message)
    return
  }
  past.push(prior)
  if (past.length > 40) past.shift()
  future = []
  typing = ''
  replaceAll({ cues: p.cues, style: p.style, sel })
  persist()
}
function issue(c: Cue) {
  if (!c.ja.trim()) return '未入力'
  if (lost(c).length) return '用語'
  const len = Array.from(c.ja.replace(/\s+/g, '')).length
  if (len > 48 || c.ja.split('\n').length > 2) return '長文'
  if ((len * 1000) / (c.end - c.start) > 9) return '早い'
  if (c.en && (!/[\u3040-\u30ff\u3400-\u9fff]/.test(c.ja) || c.ja === c.en)) return '訳文'
  return ''
}
function match(c: Cue) {
  const q = input('query').value.trim().toLocaleLowerCase()
  return (!q || (c.ja + '\n' + c.en).toLocaleLowerCase().includes(q)) && (!filter || !!issue(c))
}
function row(i: number) {
  const c = p.cues[i],
    b = document.createElement('button'),
    warn = issue(c)
  b.className = 'row' + (sel === i ? ' active' : '')
  const stamp = clock(c.start, 2, true) + '  –  ' + clock(c.end, 2, true)
  b.innerHTML = `<div class="stamp"><span class="idx">${String(i + 1).padStart(3, '0')}</span>${stamp}${c.position ? '　個別' : ''}${warn ? '<span class="warn">' + warn + '</span>' : ''}</div><span class="e"></span><span class="j"></span>`
  b.querySelector('.e')!.textContent = c.en
  b.querySelector('.j')!.textContent = c.ja || '日本語を入力してください'
  b.onclick = () => {
    video.pause()
    select(i, true)
    ja.focus({ preventScroll: true })
  }
  b.hidden = !match(c)
  return b
}
function counts() {
  label('count', String(p.cues.length))
  label('issues', String(p.cues.filter(issue).length))
  $('check').classList.toggle('active', filter)
  show('fillEmpty', p.cues.some(bare))
  if ($('none')) {
    show('none', !items.some((x) => !x.hidden))
    label('none', p.cues.length ? '該当する字幕はありません。' : '再生位置に字幕を追加できます。')
  }
}
function renderList() {
  items = p.cues.map((_, i) => row(i))
  const blank = document.createElement('p')
  blank.id = 'none'
  blank.className = 'empty'
  $('list').replaceChildren(...items, blank)
  counts()
  drawMarks()
}
function updateRow() {
  if (!items[sel]) return
  const b = row(sel)
  items[sel].replaceWith(b)
  items[sel] = b
  counts()
}
function applyFilter() {
  items.forEach((x, i) => (x.hidden = !match(p.cues[i])))
  counts()
}
function select(i: number, seek: boolean) {
  typing = ''
  items[sel]?.classList.remove('active')
  sel = i >= 0 && p.cues[i] ? i : -1
  const c = cue()
  show('inputArea', !!c)
  show('waiting', !c)
  if (c) {
    const item = items[i]
    item?.classList.add('active')
    if (item && !item.hidden) {
      const box = $('list').getBoundingClientRect(),
        r = item.getBoundingClientRect()
      if (r.top < box.top || r.bottom > box.bottom) item.scrollIntoView({ block: 'nearest' })
    }
    label('num', '#' + (i + 1))
    en.value = c.en
    ja.value = c.ja
    input('start').value = clock(c.start)
    input('end').value = clock(c.end)
    button('merge').disabled = i === p.cues.length - 1
    if (seek) go(c.start + Math.min(35, Math.floor((c.end - c.start) / 3)))
    details()
    syncStyle()
  }
  button('prev').disabled = !p.cues.length || sel <= 0
  button('next').disabled = !p.cues.length || sel >= p.cues.length - 1
  drawMarks()
  paint()
}
function details() {
  const c = cue()
  if (!c) return
  const n = Array.from(c.ja.replace(/\s+/g, '')).length
  label(
    'lineInfo',
    `${n}文字　・　${((c.end - c.start) / 1000).toFixed(2)}秒` +
      (c.position ? '　・　位置を個別設定' : '') +
      (issue(c) === '早い' ? '　・　読む時間が短めです' : '') +
      (lost(c)[0] ? `　・　単語帳の「${lost(c)[0].ja}」が未使用` : ''),
  )
  button('retrans').disabled = !c.en.trim()
}
for (const [el, key] of [
  [ja, 'ja'],
  [en, 'en'],
] as const) {
  el.onfocus = () => {
    video.pause()
    typing = ''
  }
  el.oninput = () => {
    if (!cue()) return
    record(key + sel)
    cue()[key] = el.value
    details()
    updateRow()
    paint()
    persist()
  }
}
for (const key of ['start', 'end'] as const) {
  const el = input(key)
  el.onfocus = () => {
    video.pause()
    el.select()
  }
  el.onkeydown = (e) => {
    if (e.key === 'Enter') el.blur()
    if (e.key === 'Escape') {
      el.value = clock(cue()[key])
      el.blur()
    }
  }
  el.onchange = () => {
    const v = parseClock(el.value)
    if (v === cue()[key]) {
      el.value = clock(v)
      return
    }
    change(() => {
      cue()[key] = v
    })
  }
}
function splitText(t: string, r: number, english: boolean) {
  if (!t) return ['', '']
  const all = Array.from(t)
  let n = clamp(Math.round(all.length * r), 1, all.length)
  if (english) {
    const breaks = all.map((s, i) => (s === ' ' ? i : -1)).filter((i) => i > 0)
    if (breaks.length) n = breaks.sort((a, b) => Math.abs(a - n) - Math.abs(b - n))[0]
  } else if (ja.selectionStart > 0 && ja.selectionStart < t.length)
    n = Array.from(t.slice(0, ja.selectionStart)).length
  return [all.slice(0, n).join('').trim(), all.slice(n).join('').trim()]
}
function split() {
  const c = cue()
  if (!c || c.end - c.start < 220) {
    notice('分割するには表示時間を延ばしてください。')
    return
  }
  const at = ms() > c.start + 100 && ms() < c.end - 100 ? ms() : Math.round((c.start + c.end) / 2)
  const r = (at - c.start) / (c.end - c.start)
  const [a, b] = splitText(c.ja, r, false),
    [x, y] = splitText(c.en, r, true)
  change(() => {
    p.cues.splice(sel, 1, { ...c, ja: a, en: x, end: at }, { ...c, ja: b, en: y, start: at })
    sel++
  })
}
function insert() {
  const t = ms(),
    index = findCue(p.cues, t)
  if (index !== -1) {
    notice('この時刻には字幕があります。分割するか、字幕のない位置に移動してください。')
    return
  }
  let at = p.cues.findIndex((c) => c.start > t)
  if (at < 0) at = p.cues.length
  const end = Math.min(t + 3000, p.cues[at]?.start ?? p.duration)
  if (end - t < 100) {
    notice('もう少し手前に再生位置を移動してください。')
    return
  }
  filter = false
  input('query').value = ''
  change(() => {
    p.cues.splice(at, 0, { start: t, end, ja: '', en: '' })
    sel = at
  })
  ja.focus()
}
function tab(style: boolean) {
  show('listPane', !style)
  show('stylePane', style)
  $('listTab').classList.toggle('active', !style)
  $('styleTab').classList.toggle('active', style)
  if (style) {
    if (cue() && findCue(p.cues, ms()) !== sel) {
      video.pause()
      go(cue().start + 10)
    }
    syncStyle()
  } else items[sel]?.scrollIntoView({ block: 'nearest' })
}

function go(t: number) {
  const at = clamp(t, 0, p.duration)
  if (video.readyState < 1) pendingFocus = at
  else video.currentTime = at / 1000
  drawTime()
}
function resize() {
  if (!p || $('editor').hidden) return
  const stage = $('stage')
  const ratio = Math.min(stage.clientWidth / p.width, stage.clientHeight / p.height)
  $('frame').style.width = p.width * ratio + 'px'
  $('frame').style.height = p.height * ratio + 'px'
  drawMarks()
  paint()
}
function drawMarks() {
  if (!p || $('editor').hidden) return
  const canvas = $<HTMLCanvasElement>('marks')
  canvas.width = Math.max(1, canvas.clientWidth * 2)
  canvas.height = canvas.clientHeight * 2
  const ctx = canvas.getContext('2d')!,
    scale = canvas.width / p.duration
  for (const [i, c] of p.cues.entries()) {
    ctx.fillStyle = i === sel ? '#a5f0ee' : c.ja.trim() ? '#01b3b1' : '#ebb46a'
    ctx.fillRect(
      Math.round(c.start * scale),
      5,
      Math.max(1, Math.round((c.end - c.start) * scale) - 2),
      canvas.height - 10,
    )
  }
}
let previousCaption = ''
function paint() {
  if (!p || $('editor').hidden) return
  const i = findCue(p.cues, ms()),
    c = p.cues[i]
  if (!c?.ja?.trim() || p.phase !== 'done') {
    cap.hidden = true
    previousCaption = ''
    return
  }
  const frame = $('frame')
  const ratio = frame.getBoundingClientRect().width / p.width
  const token = JSON.stringify([p.key, ratio, c.ja, c.position, p.style])
  if (previousCaption === token) return
  previousCaption = token
  const m = layout(c, p.style, p)
  cap.hidden = false
  cap.style.left = (m.x / p.width) * 100 + '%'
  cap.style.top = (m.y / p.height) * 100 + '%'
  cap.style.fontSize = m.font * ratio + 'px'
  cap.style.color = p.style.look === 'yellow' ? '#ffe361' : '#fff'
  cap.style.webkitTextStroke = p.style.look === 'box' ? '0' : 2 * m.outline * ratio + 'px #0f0f10'
  cap.style.width = (m.w + 0.3 * m.font) * ratio + 'px'
  cap.replaceChildren()
  m.lines.forEach((line, n) => {
    if (n) cap.append(document.createElement('br'))
    const s = document.createElement('span')
    s.textContent = line
    if (p.style.look === 'box') {
      s.style.background = '#0e0d0dca'
      s.style.padding = '0 .13em'
    }
    cap.append(s)
  })
}
function drawTime() {
  if (!p) return
  const t = ms()
  input('seek').value = String(t)
  label('now', clock(t, 0))
  $('playhead').style.left = clamp((t / p.duration) * 100, 0, 100) + '%'
}
function tick() {
  if (!p || $('editor').hidden) return
  const t = ms()
  if (repeat && cue() && !video.paused && t >= cue().end) {
    go(cue().start)
    return
  }
  const i = findCue(p.cues, t)
  if (p.phase === 'done' && !video.paused && i !== sel && i >= 0 && !repeat) select(i, false)
  drawTime()
  paint()
}
let raf = 0
function follow() {
  if (video.paused) return
  tick()
  raf = requestAnimationFrame(follow)
}
async function play() {
  if (!video.paused) {
    video.pause()
    return
  }
  if (repeat && cue() && findCue(p.cues, ms()) !== sel) go(cue().start)
  if (video.error) {
    notice('プレビューを作成してください。')
    return
  }
  try {
    await video.play()
  } catch (e) {
    if ((e as Error).name !== 'AbortError') throw e
  }
}
function setLoop(on: boolean) {
  repeat = on
  $('loop').classList.toggle('active', on)
  if (on && cue()) {
    go(cue().start)
    if (video.paused) play().catch(fail)
  }
}
video.onloadedmetadata = () => {
  if (pendingFocus >= 0) {
    video.currentTime = pendingFocus / 1000
    pendingFocus = -1
  }
  resize()
}
video.onerror = () => {
  if (video.getAttribute('src')) show('unplayable', true)
}
video.onplay = () => {
  setBtn('play', 'pause')
  cancelAnimationFrame(raf)
  follow()
}
video.onpause = () => {
  cancelAnimationFrame(raf)
  setBtn('play', 'play')
  tick()
}
video.onended = () => {
  if (repeat && cue()) {
    go(cue().start)
    play().catch(fail)
  }
}
video.ontimeupdate = tick
video.onseeked = tick
video.onclick = () => play().catch(fail)
input('seek').oninput = () => {
  setLoop(false)
  const t = +input('seek').value
  go(t)
  const i = findCue(p.cues, t)
  if (i >= 0 && i !== sel && p.phase === 'done') select(i, false)
}
$('speed').onchange = () => {
  video.playbackRate = parseFloat(input('speed').value)
}
new ResizeObserver(resize).observe($('stage'))
function syncStyle() {
  const c = cue(),
    loc = selectedOnly && c?.position ? c.position : p.style
  $('single').classList.toggle('active', selectedOnly)
  $('all').classList.toggle('active', !selectedOnly)
  label(
    'scopeInfo',
    selectedOnly
      ? '動画上の字幕をドラッグすると、この字幕だけ移動します。'
      : c?.position
        ? '選択中の字幕には個別設定があります。全体の位置を変えても、この字幕の位置は維持されます。'
        : '個別設定のない字幕がまとめて移動します。',
  )
  for (const key of ['X', 'Y'] as const) {
    const n = key === 'X' ? loc.x : loc.y
    input('pos' + key).value = String(n)
    label('value' + key, Number(n.toFixed(1)) + '%')
  }
  input('size').value = String(p.style.size)
  label('sizeValue', p.style.size.toFixed(1) + '%')
  label('resetPos', selectedOnly ? '全体の位置に戻す' : 'すべての字幕を下中央に戻す')
  button('resetPos').disabled = selectedOnly && !c?.position
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-y]'))
    b.classList.toggle('active', loc.y === Number(b.dataset.y) && loc.x === 50)
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-look]'))
    b.classList.toggle('active', b.dataset.look === p.style.look)
}
function move(point: Point, action: string) {
  if (selectedOnly && !cue()) {
    notice('字幕を選択してください。')
    return
  }
  record(action)
  if (selectedOnly) cue().position = point
  else Object.assign(p.style, point)
  syncStyle()
  details()
  paint()
  persist()
}
cap.onpointerdown = (e) => {
  if (e.button !== 0) return
  e.preventDefault()
  video.pause()
  const i = findCue(p.cues, ms())
  if (i < 0) return
  if (i !== sel) select(i, false)
  if (!selectedOnly && cue()?.position) {
    selectedOnly = true
    syncStyle()
    notice('個別設定のある字幕なので、この字幕だけを移動します。')
  }
  const r = cap.getBoundingClientRect()
  drag = { dx: e.clientX - r.left - r.width / 2, dy: e.clientY - r.top - r.height / 2 }
  typing = ''
  cap.setPointerCapture(e.pointerId)
  cap.classList.add('dragging')
}
cap.onpointermove = (e) => {
  if (!drag) return
  const frame = $('frame').getBoundingClientRect()
  const point = (a: number) => clamp(Math.round(1000 * a) / 10, 0, 100)
  const q = {
    x: point((e.clientX - frame.left - drag.dx) / frame.width),
    y: point((e.clientY - frame.top - drag.dy) / frame.height),
  }
  if (Math.abs(q.x - 50) < 1.2) q.x = 50
  move(q, 'drag')
}
cap.onlostpointercapture = () => {
  drag = null
  typing = ''
  cap.classList.remove('dragging')
  updateRow()
}
for (const x of ['X', 'Y']) {
  const el = input('pos' + x)
  el.oninput = () => move({ x: +input('posX').value, y: +input('posY').value }, 'pos' + x)
  el.onchange = () => {
    typing = ''
    updateRow()
  }
}
input('size').oninput = () => {
  record('size')
  p.style.size = +input('size').value
  syncStyle()
  paint()
  persist()
}
document.querySelectorAll<HTMLButtonElement>('[data-look]').forEach(
  (b) =>
    (b.onclick = () => {
      record()
      p.style.look = b.dataset.look as Style['look']
      paint()
      syncStyle()
      persist()
    }),
)
document.querySelectorAll<HTMLButtonElement>('[data-y]').forEach(
  (b) =>
    (b.onclick = () => {
      move({ x: 50, y: Number(b.dataset.y) }, '')
      updateRow()
    }),
)
function fileMenu() {
  flush()
  video.pause()
  const entries = [
    ['ja', '日本語のSRTを読み込む', '時刻が同じ行に日本語を入れます。英語と時刻は残ります。'],
    ['en', '英語のSRTを読み込む', '時刻が同じ行に英語を入れます。日本語と時刻は残ります。'],
    ['project', '編集データを開く', 'この動画の字幕・位置・スタイルを復元します。'],
    ['backup', '編集データを保存', '動画を含まない .unuhi ファイルを保存します。'],
  ] as const
  dialog(
    'ファイル',
    entries
      .map(
        ([id, title, desc]) =>
          `<button class="menuitem" id="menu-${id}">${icon(id === 'backup' ? 'save' : 'file-text')}<span>${title}<small>${desc}</small></span></button>`,
      )
      .join('') +
      (p.phase === 'done' && p.cues.some((c) => c.en.trim())
        ? menuItem(
            'menu-outside',
            'languages',
            '外部のAIで翻訳',
            '字幕を文章にして渡し、返ってきた訳を取り込みます。',
          )
        : '') +
      '<p>字幕がまだないときは、SRTをそのまま読み込みます。編集データを開くと、いまの字幕を置き換えます。どれも⌘Zで取り消せます。</p>',
    [['閉じる', dismiss]],
  )
  if ($('menu-outside')) on('menu-outside', () => outside())
  for (const [id] of entries)
    on('menu-' + id, async () => {
      dismiss()
      if (id === 'backup') {
        if (await api.backup()) notice('編集データを保存しました。')
        return
      }
      const data = await api.importFile(id)
      if (!data) return
      const replace = () => {
        filter = false
        input('query').value = ''
        change(() => {
          p.cues = data.cues
          p.style = data.style
          sel = p.cues.length ? 0 : -1
        })
        tab(false)
        notice(
          id === 'en'
            ? '英語の字幕を読み込みました。「空欄を翻訳」で日本語にできます。'
            : '字幕を読み込みました。',
        )
      }
      if (id === 'project' || !p.cues.length) replace()
      else mergeMenu(id, data.cues, replace)
    })
}
function mergeMenu(lang: 'ja' | 'en', srt: Cue[], replace: () => void) {
  const r = mergeSrt(p.cues, srt, lang),
    x = r.extra.length,
    [name, other] = lang === 'ja' ? ['日本語', '英語'] : ['英語', '日本語']
  const merge = () => {
    change(() => (p.cues = r.cues))
    tab(false)
    const left = p.cues.filter(bare).length
    notice(
      `${name}${r.matched}件を取り込みました。${other}と時刻はそのままです。` +
        (x ? `時刻の合わない${x}件は使っていません。` : '') +
        (left ? `訳のない字幕が${left}件残っています。` : ''),
    )
  }
  if (!x) return merge()
  dialog(
    r.matched ? '時刻が合わない字幕があります' : 'いまの字幕と時刻が合いません',
    `<p>SRTの${srt.length}件のうち${x}件は、いまの字幕と開始・終了の時刻が合いません（最初は ${clock(r.extra[0].start, 0, true)}）。行が分割・結合されたか、別の動画のSRTの可能性があります。</p>` +
      (r.matched
        ? `<p>「合う${r.matched}件だけ取り込む」では、合わない${x}件は使いません。いまの字幕の行・時刻・位置は変わりません。</p>`
        : '') +
      `<p>「すべて置き換える」では、いまの字幕${p.cues.length}件を消して、SRTの内容だけにします。${other}と個別の位置は失われます。⌘Zで取り消せます。</p>`,
    [
      ['キャンセル', dismiss],
      [
        'すべて置き換える',
        () => {
          dismiss()
          replace()
        },
      ],
      ...(r.matched
        ? [
            [
              `合う${r.matched}件だけ取り込む`,
              () => {
                dismiss()
                merge()
              },
              'primary',
            ] as [string, () => any, string],
          ]
        : []),
    ],
  )
}
function formatList(english: boolean) {
  const options: [Output, string, string, boolean][] = [
    ['mp4', '字幕付きMP4', '位置やスタイルを焼き込んだ動画。音声はAACで保存します。', true],
    ['srt', '日本語字幕（SRT）', '文章と時刻。動画サイトや編集ソフト向けです。', true],
    ['ass', '日本語字幕（ASS）', '位置・サイズ・色も保存します。', true],
    ['en', '英語の原文（SRT）', '英語のある行の文章と時刻を保存します。', false],
  ]
  return options
    .filter(([k]) => k !== 'en' || english)
    .map(
      ([k, a, b, checked]) =>
        `<label class="option"><input type="checkbox" name="format" value="${k}" ${checked ? 'checked' : ''}><span><b>${a}</b><small>${b}</small></span></label>`,
    )
    .join('')
}
const pickedFormats = () =>
  Array.from(
    content.querySelectorAll<HTMLInputElement>('[name="format"]:checked'),
    (el) => el.value as Output,
  )
function exportMenu() {
  flush()
  video.pause()
  const total = p.cues.length
  const empty = p.cues.filter((c) => !c.ja.trim()).length
  dialog(
    '書き出し',
    `<p>${p.width} × ${p.height}　・　${clock(p.duration, 0)}　・　字幕 ${total} 件</p>` +
      formatList(p.cues.some((c) => c.en.trim())) +
      `<p>${empty ? '日本語が空欄の字幕が' + empty + '件あります。日本語の書き出し前に入力してください。' : '選んだ場所に新しいフォルダを作成します。元の動画はそのまま残ります。'}</p>`,
    [
      ['戻る', dismiss],
      [
        '保存先を選択',
        async () => {
          const formats = pickedFormats()
          if (!formats.length) {
            notice('出力する形式を選んでください。')
            return
          }
          if (empty && formats.some((x) => x !== 'en')) {
            filter = true
            input('query').value = ''
            applyFilter()
            tab(false)
            select(
              p.cues.findIndex((c) => !c.ja.trim()),
              true,
            )
            notice('日本語を入力するか、不要な字幕を削除してください。')
            return
          }
          const result = await work('書き出し', () => api.output(formats))
          if (!result) return
          dialog(
            '書き出しが完了しました',
            `<p class="helptext">${plain(result.outputs.join('\n'))}</p><p>${plain(result.folder)}</p>`,
            [
              ['閉じる', dismiss],
              ['Finderで表示', () => api.showFolder(), 'primary'],
            ],
          )
        },
        'primary',
      ],
    ],
  )
}
const modelText: Record<ModelInfo['id'], [string, string]> = {
  small: ['文字起こし（標準モデル）', 'Whisper small.en'],
  turbo: ['文字起こし（高精度モデル）', 'Whisper large-v3-turbo'],
  qwen: ['翻訳', 'Qwen3.5'],
}
function refreshMissing(list: Models) {
  for (const m of list.items) lib.missing[m.id] = m.state === 'ready' ? 0 : m.size
  if (!p) return
  for (const m of list.items) p.missing[m.id] = m.state === 'ready' ? 0 : m.size
  label('download', downloadInfo(p.phase !== 'translate'))
}
async function settings(list?: Models) {
  if (running || opening) return
  video.pause()
  if (document.fullscreenElement) await document.exitFullscreen()
  const data = list || (await api.models())
  refreshMissing(data)
  const rows = data.items.map((m) => {
    const [title, name] = modelText[m.id]
    const state = {
      ready: 'ダウンロード済み',
      partial: `途中までダウンロード（${bytes(m.disk)}）`,
      none: '未ダウンロード',
    }[m.state]
    return (
      `<div class="model"><span><b>${title}</b><small>${name} ・ ${bytes(m.size)}</small><small class="${m.state}">${state}</small></span>` +
      (m.state === 'ready'
        ? ''
        : `<button class="secondary" id="get-${m.id}">${m.disk ? '続きから再開' : 'ダウンロード'}</button>`) +
      (m.disk
        ? `<button class="secondary" id="del-${m.id}" aria-label="${title}のモデルを削除">削除</button>`
        : '') +
      '</div>'
    )
  })
  const used = data.items.reduce((n, m) => n + m.disk, 0)
  dialog(
    '設定',
    tabs('Models') +
      '<p>字幕の作成に使うモデルです。削除しても字幕や編集内容は残り、次に使うときにもう一度ダウンロードします。</p>' +
      rows.join('') +
      `<p>使用中の容量　${bytes(used)}\n保存場所　${plain(data.folder)}</p>`,
    [
      ['Finderで表示', () => api.showModels()],
      ['閉じる', dismiss, 'primary'],
    ],
  )
  on('tabWords', () => words())
  on('tabUpdate', () => updates())
  for (const m of data.items) {
    if (m.state !== 'ready')
      on('get-' + m.id, async () => settings(await work('モデルをダウンロード', () => api.fetchModel(m.id))))
    if (m.disk) on('del-' + m.id, () => dropModel(m, data))
  }
}
const tabs = (now: string) =>
  '<div class="switch">' +
  [
    ['Models', 'モデル管理'],
    ['Words', '単語帳・口調'],
    ['Update', 'アップデート'],
  ]
    .map(([id, name]) => `<button id="tab${id}" class="${id === now ? 'active' : ''}">${name}</button>`)
    .join('') +
  '</div>'
let fresh: Update = { state: 'none', version: '', next: '', note: '' }
const movedText =
  'いまの場所からは更新できません。Unuhi を終了し、Finderで Unuhi.app を「アプリケーション」フォルダに移してから開き直してください。'
function updateText(u: Update) {
  const next = u.next ? `Unuhi ${u.next} ` : '新しいバージョン'
  return {
    none: 'この版は自動アップデートに対応していません。',
    moved: movedText,
    locked:
      'Unuhi.app を書き換える権限がないため、自動では更新できません。新しいバージョンは配布ページから入手して、入れ替えてください。',
    idle: '',
    checking: '更新を確認しています…',
    loading: '新しいバージョンをダウンロードしています…',
    ready: `${next}をダウンロードしました。再起動すると更新されます。再起動しない場合は、次に Unuhi を終了したときに更新されます。`,
    latest: '最新のバージョンです。',
    failed:
      '更新を確認できませんでした。インターネット接続を確認して、あとでもう一度お試しください。\n' + u.note,
  }[u.state]
}
async function updates(check = false) {
  if (running || opening) return
  video.pause()
  if (document.fullscreenElement) await document.exitFullscreen()
  if (check) await api.checkUpdate()
  fresh = await api.update()
  const u = fresh,
    fixed = u.state === 'moved' || u.state === 'locked'
  dialog(
    '設定',
    tabs('Update') +
      `<h3>Unuhi ${plain(u.version)}</h3><p id="updateText" role="status">${plain(updateText(u))}</p>` +
      (u.state === 'none'
        ? ''
        : `<h3>自動アップデート</h3><div class="switch"><button id="updateOn" class="${prefs.update ? 'active' : ''}">オン</button><button id="updateOff" class="${prefs.update ? '' : 'active'}">オフ</button></div>` +
          '<small id="updateNote" role="alert"></small>' +
          '<p>オンのときは、起動時と6時間ごとに新しいバージョンを確認し、見つかるとダウンロードします（約160 MB）。字幕の作成中や書き出し中に再起動することはありません。確認のときに字幕・動画・ファイル名は送りません。</p>'),
    [
      ...(fixed ? [['配布ページを開く', () => api.releases()] as [string, () => any]] : []),
      ...(['idle', 'latest', 'failed'].includes(u.state)
        ? [['更新を確認', () => updates(true)] as [string, () => any]]
        : []),
      ['閉じる', dismiss, u.state === 'ready' ? '' : 'primary'],
      ...(u.state === 'ready'
        ? [
            [
              '再起動して更新',
              async () => {
                try {
                  flush()
                  await api.restart()
                } catch (e) {
                  label('updateNote', reason(e))
                }
              },
              'primary',
            ] as [string, () => any, string],
          ]
        : []),
    ],
  )
  on('tabModels', () => settings())
  on('tabWords', () => words())
  if (u.state === 'none') return
  const turn = (update: boolean) =>
    api
      .savePrefs({ ...prefs, update })
      .then((saved) => {
        usePrefs(saved)
        return updates()
      })
      .catch((e) => label('updateNote', reason(e)))
  on('updateOn', () => turn(true))
  on('updateOff', () => turn(false))
}
function drawUpdate(u: Update) {
  fresh = u
  const ready = u.state === 'ready'
  label('updateChip', ready ? '更新できます' : 'v' + u.version)
  $('updateChip').title = ready
    ? `再起動して${u.next ? ' Unuhi ' + u.next + ' ' : '新しいバージョン'}にする`
    : `Unuhi ${u.version}（クリックして更新を確認）`
  $('updateChip').classList.toggle('ready', ready)
}
api.updated((u) => {
  const before = fresh.state
  drawUpdate(u)
  if (modal.open && document.getElementById('updateText')) updates().catch(fail)
  else if (u.state === 'ready' && before !== 'ready')
    notice(
      `${u.next ? 'Unuhi ' + u.next : '新しいバージョン'} に更新できます。右上の「更新できます」から再起動してください。`,
    )
})
async function words(next?: Prefs, focus = false) {
  if (running || opening) return
  video.pause()
  if (document.fullscreenElement) await document.exitFullscreen()
  usePrefs(next || (await api.prefs()))
  dialog(
    '設定',
    tabs('Words') +
      '<p>日本語に翻訳するときに使います。すべての動画に共通の設定です。</p>' +
      (prefs.damaged
        ? '<p>設定ファイルを読み込めなかったため、空の状態で表示しています。変更を保存すると、元のファイルは settings.broken.json として残します。</p>'
        : '') +
      `<h3>口調</h3><div class="switch"><button id="toneOff" class="${prefs.polite ? '' : 'active'}">指定なし</button><button id="toneOn" class="${prefs.polite ? 'active' : ''}">丁寧（です・ます）</button></div>` +
      `<h3>単語帳 <small>${prefs.terms.length} / 200</small></h3><div id="terms"></div>` +
      `<div class="term"><input id="termEn" maxlength="40" aria-label="英語" placeholder="英語　例: ship" spellcheck="false" />${icon('arrow-right')}<input id="termJa" maxlength="40" aria-label="日本語の訳語" placeholder="日本語　例: リリースする" /><button class="secondary" id="termAdd">追加</button></div>` +
      '<small id="termNote" role="alert"></small>' +
      "<p>単語の単位で照合し、大文字と小文字、語尾の s・es・'s は区別しません。ed や ing の形は別に登録してください。変更は次の翻訳から使い、すでにある訳は変わりません。訳語が使われていない字幕は「要確認」に「用語」と出ます。</p>",
    [['閉じる', dismiss, 'primary']],
  )
  const save = (change: Partial<Prefs>, again = false) =>
    Promise.resolve()
      .then(() => api.savePrefs(cleanPrefs({ ...prefs, ...change })))
      .then((saved) => words(saved, again))
      .catch((e) => label('termNote', reason(e)))
  for (const t of prefs.terms) {
    const row = document.createElement('div'),
      del = document.createElement('button')
    row.className = 'term'
    row.innerHTML = '<span></span>' + icon('arrow-right') + '<span></span>'
    row.children[0].textContent = t.en
    row.children[2].textContent = t.ja
    del.className = 'icon'
    del.title = '削除'
    del.innerHTML = icon('trash-2')
    del.onclick = () => save({ terms: prefs.terms.filter((x) => x !== t) })
    row.append(del)
    $('terms').append(row)
  }
  drawIcons($('terms'))
  const add = () =>
    save({ terms: [...prefs.terms, { en: input('termEn').value, ja: input('termJa').value }] }, true)
  on('termAdd', add)
  for (const id of ['termEn', 'termJa'])
    input(id).onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) add()
    }
  on('toneOff', () => save({ polite: false }))
  on('toneOn', () => save({ polite: true }))
  on('tabModels', () => settings())
  on('tabUpdate', () => updates())
  if (focus) input('termEn').focus()
}
function dropModel(m: ModelInfo, list: Models) {
  const [title, name] = modelText[m.id],
    whole = m.state === 'ready'
  dialog(
    whole ? 'モデルを削除しますか？' : '途中のデータを削除しますか？',
    `<p>${title}　${name}</p><p>` +
      (whole
        ? `このMacから削除して、約${bytes(m.disk)}の空きを作ります。次に使うときは、もう一度ダウンロードします。`
        : `途中までダウンロードした約${bytes(m.disk)}を削除します。次は最初からダウンロードします。`) +
      '\n字幕や編集内容は変わりません。この操作は取り消せません。</p>',
    [
      ['戻る', () => settings(list)],
      [
        whole ? 'モデルを削除' : '途中のデータを削除',
        async () => settings(await api.removeModel(m.id)),
        'primary',
      ],
    ],
  )
}
function help() {
  video.pause()
  dialog(
    'Unuhi の使い方',
    `<p class="helptext"><b>1　動画を選ぶ</b><br>英語音声のある動画を開き、「字幕を自動作成」をクリック。初回のみモデルを取得します。取得したモデルは右上の歯車から確認・削除できます。</p>
  <p class="helptext"><b>たくさんの動画があるとき</b><br>複数の動画やフォルダをドロップすると、一覧に追加します。「字幕を作成」で上から順に処理し、終わったらチェックを入れてまとめて書き出せます。</p>
  <p class="helptext"><b>2　字幕を見直す</b><br>一覧をクリックして英語と日本語を編集します。時刻は「時:分:秒.ミリ秒」で入力。「要確認」には空欄や長い文、読む時間の短い字幕、単語帳の訳語が使われていない字幕などが並びます。</p>
  <p class="helptext"><b>外部のAIで翻訳する</b><br>「文字起こしだけ行う」で英語の字幕を作り、「空欄を翻訳」の「外部のAIで…」から文章をコピーしてChatGPTなどに渡します。返答をコピーして取り込むと、空欄に訳が入ります。</p>
  <p class="helptext"><b>3　見た目を調整する</b><br>字幕をドラッグして移動できます。「スタイル」で全体や個別の位置、文字サイズや色を設定します。</p>
  <p class="helptext"><b>4　書き出す</b><br>動画と字幕ファイルを同時に保存できます。編集内容はこのMacに自動保存されます。</p>
  <p>Space で再生・停止、← → で5秒移動。⌘S で保存、⌘Z で取り消し。左上のロゴでホームに戻ります。</p>
  <hr><small>モデルの利用条件</small><div><button id="qwen" class="link">Qwen / Apache 2.0</button></div><small>サンプル映像　NASA Scientific Visualization Studio</small><div><button id="sample" class="link">サンプル動画を開く</button></div>`,
    [['閉じる', dismiss, 'primary']],
  )
  on('qwen', () => api.license())
  on('sample', () => {
    dismiss()
    return openApp(api.demo)
  })
}
on('brand', home)
on('batchChip', home)
// With automatic updates off, looking at the version must not contact the server.
on('updateChip', () => updates(prefs.update))
const choose = async () => {
  if (!opening && !running) await take(await api.choose())
}
on('addMovies', choose)
on('demo', () => openApp(api.demo))
on('help', help)
on('settings', () => settings())
api.settings((tab) => {
  ;(tab === 'update' ? updates(true) : settings()).catch(fail)
})
on('dropzone', choose)
$('dropzone').onkeydown = (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    choose().catch(fail)
  }
}
const undrag = () => {
  for (const id of ['dropzone', 'library']) $(id).classList.remove('drag')
}
document.ondragover = (e) => {
  e.preventDefault()
  if (!$('home').hidden && !modal.open && !busy)
    for (const id of ['dropzone', 'library']) $(id).classList.add('drag')
}
document.ondragleave = (e) => {
  if (!e.relatedTarget) undrag()
}
document.ondrop = (e) => {
  e.preventDefault()
  undrag()
  const files = Array.from(e.dataTransfer?.files || [])
  if (!files.length || modal.open || opening || running) return
  api
    .drop(files)
    .then((kind) => {
      if (kind === 'none') notice('読み込めない項目です。「動画を追加」から選んでください。')
      return take(kind)
    })
    .catch(fail)
}
on('startJob', () => execute())
on('hearOnly', () => execute(false))
on('manual', async () => {
  if (p.phase === 'listen' || p.phase === 'translate') {
    const finish = async () => setProject(await api.finishPartial(), true)
    if (!p.cues.length) return finish()
    dialog(
      'ここまでの字幕を編集しますか？',
      '<p>残りの文字起こしは終了します。英語のある行は一覧の「空欄を翻訳」で翻訳できます。</p>',
      [
        ['戻る', dismiss],
        ['編集する', finish, 'primary'],
      ],
    )
    return
  }
  p.phase = 'done'
  mode(true)
  insert()
  tab(false)
})
on('proxy', async () => {
  const v = await work('プレビュー動画を作成', api.proxy)
  p.media = v.media
  show('unplayable', false)
  video.src = p.media
  video.load()
})
on('undo', () => restore(true))
on('redo', () => restore(false))
on('play', play)
on('volume', () => {
  video.muted = !video.muted
  setBtn('volume', video.muted ? 'volume-x' : 'volume-2')
})
on('expand', () => (document.fullscreenElement ? document.exitFullscreen() : $('player').requestFullscreen()))
on('loop', () => setLoop(!repeat))
on('prev', () => select(sel - 1, true))
on('next', () => select(sel + 1, true))
on('listTab', () => tab(false))
on('styleTab', () => tab(true))
on('position', () => tab(true))
on('all', () => {
  selectedOnly = false
  syncStyle()
})
on('single', () => {
  selectedOnly = true
  syncStyle()
})
on('resetPos', () => {
  const reset = () =>
    change(() => {
      if (selectedOnly) {
        if (cue()) delete cue().position
      } else {
        for (const c of p.cues) delete c.position
        p.style.x = 50
        p.style.y = 85
      }
    })
  if (!selectedOnly && p.cues.some((c) => c.position))
    dialog('個別の位置も戻しますか？', '<p>すべての字幕を下中央に配置します。</p>', [
      ['戻る', dismiss],
      ['下中央に戻す', reset, 'primary'],
    ])
  else reset()
})
on('clearStyle', () =>
  change(() => {
    const { size, look } = defaults()
    Object.assign(p.style, { size, look })
  }),
)
on('split', split)
on('insert', insert)
on('merge', () =>
  change(() => {
    const first = cue(),
      second = p.cues[sel + 1]
    if (!second) return
    first.end = second.end
    first.en = (first.en + ' ' + second.en).trim()
    first.ja = (first.ja + '\n' + second.ja).trim()
    p.cues.splice(sel + 1, 1)
  }),
)
on('remove', () =>
  change(() => {
    p.cues.splice(sel, 1)
    sel = Math.min(sel, p.cues.length - 1)
    if (sel < 0) setLoop(false)
  }),
)
on('retrans', () => runOptions(true))
on('fillEmpty', () => runOptions(false))
on('files', fileMenu)
on('importSrt', fileMenu)
on('export', exportMenu)
on('check', () => {
  filter = !filter
  applyFilter()
})
input('query').oninput = applyFilter
window.addEventListener('keydown', (e) => {
  if (modal.open || $('editor').hidden) return
  const edit =
    e.target instanceof HTMLTextAreaElement ||
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    try {
      flush()
      notice('保存しました。')
    } catch (err) {
      fail(err)
    }
    return
  }
  if (edit) return
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault()
    restore(!e.shiftKey)
  }
  if (e.code === 'Space') {
    e.preventDefault()
    play().catch(fail)
  }
  if (['ArrowRight', 'ArrowLeft'].includes(e.key)) {
    e.preventDefault()
    setLoop(false)
    go(ms() + (e.key === 'ArrowRight' ? 1 : -1) * 5000)
    const i = findCue(p.cues, ms())
    if (i >= 0) select(i, false)
  }
})
function wave() {
  const svg = $('signal')
  let html =
    '<defs><linearGradient id="wave-g"><stop stop-color="#01b3b1" stop-opacity="0"/><stop offset=".18" stop-color="#01b3b1"/><stop offset=".48" stop-color="#015f80"/><stop offset=".8" stop-color="#3cc4c3"/><stop offset="1" stop-color="#3cc4c3" stop-opacity="0"/></linearGradient></defs>'
  for (let n = 0; n < 28; n++) {
    const pts = []
    for (let x = 0; x <= 880; x += 4) {
      const a = (x - 440) / 440,
        f = n / 27
      const h = Math.pow(Math.cos(a * 1.57), 0.8)
      const y =
        100 +
        h * (Math.sin(x / 54 + f * 3.2) * 45 + Math.cos(x / 34 - f * 2) * 22 + Math.sin(x / 110 + f) * 19)
      pts.push((x ? 'L' : 'M') + x + ' ' + y.toFixed(1))
    }
    html += `<path d="${pts.join(' ')}" fill="none" stroke="url(#wave-g)" stroke-opacity="${0.22 + Math.sin((n / 27) * Math.PI) * 0.35}" stroke-width="1.1"/>`
  }
  svg.innerHTML = html
}
drawIcons()
wave()
api
  .prefs()
  .then(async (saved) => {
    usePrefs(saved)
    drawUpdate(await api.update())
    if (fresh.state === 'moved' && saved.update)
      notice('「アプリケーション」フォルダに移すと、自動で更新できるようになります。')
  })
  .catch(fail)
home().catch(fail)
