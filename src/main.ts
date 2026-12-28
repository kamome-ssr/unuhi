import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  ipcMain,
  powerSaveBlocker,
  shell,
  session,
} from 'electron'
import { join, resolve, basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  readdirSync,
  mkdirSync,
  statSync,
  rmSync,
} from 'node:fs'
import { writeFile, readFile, stat, statfs, mkdtemp, rmdir } from 'node:fs/promises'
import {
  type Edit,
  type View,
  type Project,
  type Asr,
  type Output,
  type Prefs,
  type Entry,
  type Library,
  type Picked,
  type Added,
  type Batch,
  type Update,
  type Summary,
  type Exported,
  type Sheets,
  type Fill,
  type Taken,
  parseSrt,
  validate,
  demoCues,
  clamp,
  asrOpen,
  cleanPrefs,
  toEntry,
  byName,
  pending,
  remaining,
  bare,
  sheets,
  fillAll,
  matcher,
  share,
  sheetOnly,
} from './subtitles'
import {
  type Job,
  type Model,
  type Tools,
  needed,
  withTranslator,
  model,
  kind,
  inventory,
  discard,
} from './runtime'
import {
  probe,
  generate,
  preview,
  proxyVideo,
  exportProject,
  exportInto,
  extensions,
  playable,
  fileKey,
  collect,
  mp4Bytes,
  stems,
  stemOf,
  writeSheets,
  readReplies,
  timeTag,
  brief,
  diskFull,
  each,
} from './media'

app.setName('Unuhi')
const test = !app.isPackaged && process.env.KOTO_TEST === '1'
if (test && process.env.KOTO_DATA) app.setPath('userData', process.env.KOTO_DATA)
const root = app.getPath('userData')
const assets = join(__dirname, '../assets')
const binaries = app.isPackaged ? join(process.resourcesPath, 'engines') : join(__dirname, '../engines')
const dev = (key: string, path: string) => (!app.isPackaged && process.env[key]) || path
const t: Tools = {
  root,
  font: join(assets, 'BIZUDGothic-Bold.ttf'),
  models: dev('KOTO_MODELS', join(root, 'models')),
  ffmpeg: dev('KOTO_FFMPEG', join(binaries, 'ffmpeg')),
  ffprobe: dev('KOTO_FFPROBE', join(binaries, 'ffprobe')),
  whisper: dev('KOTO_WHISPER', join(binaries, 'whisper-cli')),
  llama: dev('KOTO_LLAMA', join(binaries, 'llama', 'llama-server')),
}
const store = join(root, 'projects')
let win: BrowserWindow,
  active: Project | undefined,
  abort: AbortController | undefined,
  lastFolder = '',
  batch: Set<string> | undefined, // Videos the running batch has not finished yet.
  picked: string[] = [], // Kept here so the page never handles file paths.
  closing = false,
  restarting = false
const demoKey = 'sample'
function current() {
  if (!active) throw Error('動画を開いてください。')
  return active
}
function idle() {
  if (restarting) throw Error('更新のため再起動しています。')
  if (abort)
    throw Error(
      batch
        ? 'まとめて処理している間は使えません。ホームで「停止」を押すか、終わってからお試しください。'
        : '処理中です。終了後にお試しください。',
    )
}
function free(key: string) {
  if (abort && !batch) idle()
  if (batch?.has(key)) throw Error('この動画は処理の順番待ちです。終わってから開いてください。')
}
// For edits only: these may run beside a batch, as long as the open video is not part of it.
const calm = () => free(current().key)
function projectPath(key: string) {
  if (!/^[0-9a-f]{32}$/.test(key) && key !== demoKey) throw Error('プロジェクトが無効です。')
  return join(store, key + '.json')
}
function write(p: Project) {
  validate(p, p.duration)
  p.updated = Date.now()
  const path = projectPath(p.key)
  writeFileSync(path + '.new', JSON.stringify(p), { mode: 0o600 })
  renameSync(path + '.new', path)
}
const persist = () => write(current())
const prefsFile = join(root, 'settings.json')
function prefs(): Prefs {
  try {
    return cleanPrefs(JSON.parse(readFileSync(prefsFile, 'utf8')))
  } catch (e: any) {
    return { polite: false, terms: [], asr: 'small', update: true, damaged: e.code !== 'ENOENT' }
  }
}
function storePrefs(next: Prefs) {
  writeFileSync(prefsFile + '.new', JSON.stringify({ version: 1, ...next }, null, 2), { mode: 0o600 })
  renameSync(prefsFile + '.new', prefsFile)
}
function remember(asr: Asr) {
  const now = prefs()
  if (!now.damaged && now.asr !== asr) storePrefs({ ...now, asr })
}
function load(key: string): Project {
  const p = JSON.parse(readFileSync(projectPath(key), 'utf8')) as Project
  if (p.key !== key) throw Error('プロジェクトを読み込めません。')
  validate(p, p.duration)
  return p
}
const missing = () => ({ small: needed(t, 'small'), turbo: needed(t, 'turbo'), qwen: needed(t, 'qwen') })
function view(): View {
  const p = current()
  const media = pathToFileURL(existsSync(preview(t, p)) ? preview(t, p) : p.file).href
  return {
    ...p,
    media,
    missing: missing(),
  }
}
function asr(raw: unknown): Asr {
  return raw === 'turbo' ? 'turbo' : 'small'
}
async function task<T>(fn: (job: Job) => Promise<T>) {
  idle()
  const lock = powerSaveBlocker.start('prevent-app-suspension')
  abort = new AbortController()
  const signal = abort.signal
  try {
    return await fn({
      signal,
      progress: (p) => {
        if (win.isDestroyed()) return
        win.setProgressBar(clamp(p.fraction, 0, 1))
        win.webContents.send('progress', p)
      },
    })
  } catch (e: any) {
    if (signal.aborted && !String(e.message).includes('字幕ファイルは')) throw Error('処理を中止しました。')
    throw e
  } finally {
    if (!win.isDestroyed()) win.setProgressBar(-1)
    powerSaveBlocker.stop(lock)
    abort = undefined
    if (closing) setImmediate(() => win.isDestroyed() || win.close())
    closing = false
  }
}
const gone = '元動画が見つかりません。元の場所に戻すか、新しく動画を開いて字幕ファイルを読み込んでください。'
const changed = '元動画の内容か更新日時が変わりました。もう一度動画を選び直してください。'
async function openMovie(file: string, demo = false) {
  if (!playable(file)) throw Error('MP4・MOV・M4V・WebM・MKVの動画を選択してください。')
  if (!existsSync(file)) throw Error(gone)
  const p = await task((job) => probe(t, resolve(file), job))
  if (demo) {
    p.key = demoKey
    p.name = '月の満ち欠け.mp4'
    p.phase = 'done'
    p.cues = demoCues()
  }
  p.asr = prefs().asr
  if (existsSync(projectPath(p.key))) {
    const saved = load(p.key)
    if (saved.duration !== p.duration) throw Error('前回と動画の長さが違います。')
    Object.assign(p, {
      cues: saved.cues,
      style: saved.style,
      phase: saved.phase,
      until: saved.until,
      asr: asr(saved.asr),
      error: saved.error,
      exported: saved.exported,
    })
  }
  active = p
  persist()
  return view()
}
async function reopen(id: string) {
  free(id)
  const p = load(id)
  if (!existsSync(p.file)) throw Error(gone)
  if (id !== demoKey && (await fileKey(p.file)) !== id) throw Error(changed)
  free(id)
  p.asr = asr(p.asr)
  active = p
  return view()
}
function shape(): Picked {
  if (!picked.length) return 'none'
  return picked.length === 1 && statSync(picked[0], { throwIfNoEntry: false })?.isFile() ? 'one' : 'many'
}
async function add(paths: string[], job: Job): Promise<Added> {
  const { files, failed } = await collect(paths, job.signal)
  if (!files.length)
    throw Error(
      (failed.length ? '読み込めない項目がありました。\n' + failed.slice(0, 8).join('\n') + '\n' : '') +
        '追加できる動画がありません。MP4・MOV・M4V・WebM・MKVに対応しています。',
    )
  const r: Added = { added: 0, known: 0, failed },
    ear = prefs().asr
  for (const [i, file] of files.entries()) {
    job.signal.throwIfAborted()
    job.progress({
      stage: '動画を追加中',
      detail: `${i + 1} / ${files.length}　${basename(file)}`,
      fraction: i / files.length,
    })
    let p: Project
    try {
      if (existsSync(projectPath(await fileKey(file)))) {
        r.known++
        continue
      }
      p = await probe(t, file, job)
    } catch {
      job.signal.throwIfAborted()
      r.failed.push(basename(file))
      continue
    }
    p.asr = ear
    write(p)
    r.added++
  }
  return r
}
const cache = new Map<string, { stamp: string; entry: Entry }>()
function library(): Library {
  const seen = new Set<string>()
  for (const n of readdirSync(store)) {
    if (!/^[a-f0-9]{32}\.json$/.test(n)) continue
    const key = n.slice(0, -5)
    try {
      const s = statSync(join(store, n)),
        stamp = s.mtimeMs + '/' + s.size
      if (cache.get(key)?.stamp !== stamp) {
        const p = load(key)
        cache.set(key, { stamp, entry: toEntry(p, basename(dirname(p.file)), mp4Bytes(p)) })
      }
      seen.add(key)
    } catch {}
  }
  for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key)
  return {
    items: [...cache.values()].map((c) => c.entry).sort(byName),
    missing: missing(),
    waiting: [...(batch || [])],
  }
}
function keysOf(raw: unknown) {
  if (!Array.isArray(raw) || !raw.every((k) => typeof k === 'string' && /^[0-9a-f]{32}$/.test(k)))
    throw Error('動画の指定が正しくありません。')
  return new Set(raw as string[])
}
type Watch = (map?: (f: number) => number) => Job
async function runAll(
  kind: Batch['kind'],
  todo: Entry[],
  job: Job,
  step: (e: Entry, i: number, watch: Watch) => Promise<void>,
  before?: (inner: Job) => Promise<void>,
) {
  const state: Batch = {
    kind,
    total: todo.length,
    index: 0,
    key: '',
    name: '',
    stage: '準備中',
    fraction: 0,
    failed: 0,
    left: 0,
  }
  let ahead = todo.reduce((n, e) => n + e.duration, 0),
    behind = 0,
    began = 0,
    sent = 0
  const emit = (now = false) => {
    if (win.isDestroyed() || (!now && Date.now() - sent < 200)) return
    sent = Date.now()
    const part = state.key ? todo[state.index].duration * state.fraction : 0
    state.left = began ? remaining(Date.now() - began, behind + part, ahead - part) : 0
    win.setProgressBar(state.key ? (state.index + state.fraction) / state.total : clamp(state.fraction, 0, 1))
    win.webContents.send('batch', state)
  }
  const watch: Watch = (map = (f) => f) => ({
    signal: job.signal,
    progress: (v) => {
      // Before the first video this is a model download, where the megabytes are worth showing.
      state.stage = state.key ? v.stage : v.stage + '　' + v.detail
      state.fraction = clamp(map(v.fraction), 0, 1)
      emit()
    },
  })
  batch = new Set(todo.map((e) => e.key))
  if (active && batch.has(active.key)) active = undefined
  try {
    emit(true)
    await before?.(watch())
    began = Date.now()
    return await each(todo, job.signal, async (e, i) => {
      Object.assign(state, { index: i, key: e.key, name: e.name, stage: '準備中', fraction: 0 })
      emit(true)
      try {
        await step(e, i, watch)
        behind += e.duration
      } catch (err) {
        state.failed++
        throw err
      } finally {
        ahead -= e.duration
        batch?.delete(e.key)
      }
    })
  } finally {
    batch = undefined
    if (!win.isDestroyed()) win.webContents.send('batch', null)
  }
}
const make = (keys: Set<string>, ear: Asr, local: boolean): Promise<Summary> =>
  task(async (job) => {
    const todo = library().items.filter((e) => keys.has(e.key) && (pending(e) || (local && e.bare)))
    if (!todo.length) throw Error('字幕を作成できる動画がありません。')
    const words = prefs()
    remember(ear)
    return runAll(
      local ? 'make' : 'hear',
      todo,
      job,
      async (e, _i, watch) => {
        const p = load(e.key)
        p.asr = asrOpen(p) ? ear : asr(p.asr)
        delete p.error
        if (p.phase === 'done') p.phase = 'translate'
        try {
          if (!existsSync(p.file)) throw Error('元動画が見つかりません。元の場所に戻してください。')
          if ((await fileKey(p.file)) !== p.key)
            throw Error('元動画の内容か更新日時が変わりました。動画を追加し直してください。')
          const inner = watch((f) => (!local ? f : p.phase === 'translate' ? 0.3 + 0.7 * f : 0.3 * f))
          await generate(t, p, inner, async () => write(p), words, local)
          delete p.exported
        } catch (err) {
          if (!job.signal.aborted && !diskFull(err)) p.error = brief(err)
          throw err
        } finally {
          write(p)
        }
      },
      // Fetch every model first, so a network problem stops the run before any video is touched.
      async (inner) => {
        const need = new Set<Model>()
        for (const e of todo)
          if (['empty', 'listen'].includes(e.phase)) need.add(asrOpen(e) ? ear : asr(e.asr))
        if (local) need.add('qwen')
        for (const k of need) await model(t, k, inner)
      },
    )
  })
function checkFormats(formats: Output[]) {
  if (
    !Array.isArray(formats) ||
    !formats.length ||
    !formats.every((f) => ['mp4', 'srt', 'ass', 'en'].includes(f))
  )
    throw Error('形式が正しくありません。')
}
async function askFolder() {
  const { filePaths } = await dialog.showOpenDialog(win, {
    title: '書き出し先を選択',
    buttonLabel: 'ここに書き出す',
    properties: ['openDirectory', 'createDirectory'],
  })
  return filePaths[0]
}
async function exportAll(keys: Set<string>, formats: Output[]): Promise<Exported | null> {
  idle()
  checkFormats(formats)
  const ja = formats.some((f) => f !== 'en')
  const todo = library().items.filter(
    (e) => keys.has(e.key) && e.phase === 'done' && e.count && !(ja && e.blank),
  )
  if (!todo.length)
    throw Error('書き出せる動画がありません。字幕を作成し、日本語の空欄をなくしてからお試しください。')
  const parent = await askFolder()
  if (!parent) return null
  return task(async (job) => {
    if (formats.includes('mp4')) {
      const need = todo.reduce((n, e) => n + e.bytes, 0) * 1.1,
        disk = await statfs(parent),
        room = disk.bavail * disk.bsize
      const gb = (n: number) => (n / 1e9).toFixed(1) + ' GB'
      if (room < need)
        throw Error(
          `保存先の空き容量が足りません。\n必要 約${gb(need)} ／ 空き ${gb(room)}\nMP4を外すか、別の保存先を選んでください。`,
        )
    }
    const folder = await mkdtemp(join(parent, 'Unuhi_字幕_' + timeTag() + '-'))
    lastFolder = folder
    const names = stems(todo.map((e) => e.name)),
      notes: string[] = []
    const r = await runAll('export', todo, job, async (e, i, watch) => {
      const p = load(e.key)
      try {
        if (formats.includes('mp4') && !existsSync(p.file)) throw Error('元動画が見つかりません。')
        await exportInto(t, p, formats, folder, names[i], watch())
      } catch (err) {
        if (!job.signal.aborted) notes.push(e.name + '　' + brief(err))
        throw err
      }
      p.exported = Date.now()
      write(p)
    })
    lastFolder = folder // Another folder may have been made from the editor meanwhile.
    return { ...r, folder, notes }
  })
}
async function askReplies() {
  const { filePaths } = await dialog.showOpenDialog(win, {
    title: 'AIの返答を保存したファイルまたはフォルダを選択',
    buttonLabel: '取り込む',
    properties: ['openFile', 'openDirectory', 'multiSelections'],
    filters: [{ name: 'テキスト', extensions: ['txt', 'md'] }],
  })
  return filePaths.length ? readReplies(filePaths) : null
}
async function sheet(how: unknown): Promise<Sheets | null> {
  calm()
  const p = current(),
    list = sheets(p.key, p.cues, prefs()),
    lines = p.cues.filter(bare).length
  if (!list.length) throw Error('訳のない字幕はありません。')
  if (how === 'copy') {
    await clipboard.writeText(list[0])
    return { folder: '', parts: 1, movies: 1, lines: Math.min(lines, share) }
  }
  const parent = await askFolder()
  if (!parent) return null
  const folder = await mkdtemp(join(parent, stemOf(p.name) + '_翻訳用_' + timeTag() + '-'))
  await writeSheets(folder, stemOf(p.name), list)
  lastFolder = folder
  return { folder, parts: list.length, movies: 1, lines }
}
// Nothing is saved here. The editor applies the result, so that it can be undone.
async function reply(how: unknown): Promise<Fill | null> {
  calm()
  const p = current()
  if (how === 'paste') {
    const text = await clipboard.readText()
    if (!text.trim())
      throw Error('クリップボードに文章がありません。AIの返答をコピーしてからお試しください。')
    return fillAll(p.key, p.cues, [{ name: '', text }])
  }
  const list = await askReplies()
  return list && fillAll(p.key, p.cues, list)
}
async function sheetAll(keys: Set<string>): Promise<Sheets | null> {
  idle()
  const todo = library().items.filter((e) => keys.has(e.key) && e.phase === 'done' && e.bare)
  if (!todo.length) throw Error('訳のない字幕がある動画がありません。')
  const parent = await askFolder()
  if (!parent) return null
  return task(async (job) => {
    const folder = await mkdtemp(join(parent, 'Unuhi_翻訳用_' + timeTag() + '-')),
      names = stems(todo.map((e) => e.name)),
      r: Sheets = { folder, parts: 0, movies: todo.length, lines: 0 },
      words = prefs()
    lastFolder = folder
    for (const [i, e] of todo.entries()) {
      job.signal.throwIfAborted()
      job.progress({ stage: '翻訳用のファイルを作成中', detail: e.name, fraction: i / todo.length })
      const list = sheets(e.key, load(e.key).cues, words)
      await writeSheets(folder, names[i], list)
      r.parts += list.length
      r.lines += e.bare
    }
    return r
  })
}
async function replyAll(): Promise<Taken | null> {
  idle()
  const files = await askReplies()
  if (!files) return null
  return task(async (job) => {
    job.progress({ stage: '翻訳を取り込み中', detail: `${files.length}個のファイル`, fraction: 0 })
    const movies = library()
        .items.filter((e) => e.phase === 'done' && e.count)
        .map((e) => load(e.key)),
      match = matcher(movies),
      sorted = new Map<string, typeof files>(),
      r: Taken = { movies: 0, filled: 0, kept: 0, unknown: 0, left: 0, lost: [] }
    for (const f of files) {
      const key = match(f.text)
      if (key) sorted.set(key, [...(sorted.get(key) || []), f])
      else r.lost.push(f.name)
    }
    let only = 0
    for (const [key, list] of sorted) {
      job.signal.throwIfAborted()
      const p = movies.find((m) => m.key === key)!
      let got: Fill
      try {
        got = fillAll(key, p.cues, list)
      } catch (e: any) {
        if (e.message === sheetOnly) only++
        else r.lost.push(...list.map((f) => f.name))
        continue
      }
      r.lost.push(...got.lost)
      r.kept += got.kept
      r.unknown += got.unknown
      r.left += got.left
      if (!got.filled) continue
      r.filled += got.filled
      r.movies++
      p.cues = got.cues
      delete p.error
      delete p.exported
      write(p)
      if (active?.key === key) active = undefined
    }
    if (only && only === sorted.size && !r.lost.length)
      throw Error('選んだのは翻訳用のファイルです。AIの返答を保存したファイルを選んでください。')
    return r
  })
}
function register() {
  const handle = (channel: string, f: (...args: any[]) => any) =>
    ipcMain.handle(channel, (e, ...args) => {
      if (e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame)
        throw Error('無効な画面です。')
      return f(...args)
    })
  handle('library', library)
  handle('remove', (list: unknown) => {
    idle()
    for (const key of keysOf(list)) {
      if (active?.key === key) active = undefined
      rmSync(projectPath(key), { force: true })
      rmSync(join(root, 'preview-' + key + '.mp4'), { force: true })
    }
  })
  handle('choose', async () => {
    idle()
    const { filePaths } = await dialog.showOpenDialog(win, {
      title: '動画またはフォルダを選択',
      properties: ['openFile', 'openDirectory', 'multiSelections'],
      filters: [{ name: '動画', extensions }],
    })
    picked = filePaths
    return shape()
  })
  handle('drop', (paths: unknown) => {
    idle()
    picked = Array.isArray(paths) ? paths.filter((x) => typeof x === 'string' && x) : []
    return shape()
  })
  handle('openPicked', () => {
    if (!picked[0]) throw Error('動画を選択してください。')
    return openMovie(picked[0])
  })
  handle('addPicked', () => task((job) => add(picked, job)))
  handle('make', (list: unknown, ear: unknown, local: unknown) =>
    make(keysOf(list), asr(ear), local !== false),
  )
  handle('sheet', sheet)
  handle('reply', reply)
  handle('sheetAll', (list: unknown) => sheetAll(keysOf(list)))
  handle('replyAll', replyAll)
  handle('exportAll', (list: unknown, formats: Output[]) => exportAll(keysOf(list), formats))
  handle('demo', () => openMovie(join(assets, 'moon.mp4'), true))
  handle('previous', reopen)
  handle('view', view)
  ipcMain.on('save', (event, key: string, edit: Edit) => {
    try {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
        throw Error('保存元が不正です。')
      calm()
      const p = current()
      if (key !== p.key || p.phase === 'listen' || p.phase === 'translate')
        throw Error('処理中の字幕は保存できません。')
      validate(edit, p.duration)
      p.style = edit.style
      p.cues = edit.cues
      p.phase = p.cues.length ? 'done' : 'empty'
      delete p.error
      delete p.exported
      persist()
      event.returnValue = ''
    } catch (e: any) {
      event.returnValue = e.message || '保存に失敗しました。'
    }
  })
  handle('start', (ear: unknown, local: unknown) =>
    task(async (job) => {
      const p = current()
      if (asrOpen(p)) {
        p.asr = asr(ear)
        remember(p.asr)
      }
      delete p.error
      if (p.phase === 'done' && p.cues.some(bare)) p.phase = 'translate'
      try {
        await generate(t, p, job, async () => persist(), prefs(), local !== false)
      } finally {
        persist()
      }
      return view()
    }),
  )
  handle('finishPartial', () => {
    calm()
    const p = current()
    delete p.error
    p.phase = p.cues.length ? 'done' : 'empty'
    p.until = 0
    persist()
    return view()
  })
  handle('redoLine', (i: number) =>
    task(async (job) => {
      const p = current()
      if (!Number.isInteger(i) || !p.cues[i]?.en.trim()) throw Error('原文がありません。')
      const result = await withTranslator(t, job, prefs(), (fn) => fn(p.cues, i))
      if (!result) throw Error('訳文を取得できませんでした。英文を短くしてお試しください。')
      return result
    }),
  )
  handle('cancel', () => abort?.abort())
  handle('proxy', () =>
    task(async (job) => {
      await proxyVideo(t, current(), job)
      return view()
    }),
  )
  handle('backup', async () => {
    calm()
    const p = current()
    const { filePath } = await dialog.showSaveDialog(win, {
      title: '編集データを保存',
      defaultPath: p.name + '.unuhi',
      filters: [{ name: 'Unuhi', extensions: ['unuhi'] }],
    })
    if (!filePath) return false
    if (!filePath.endsWith('.unuhi') || filePath === p.file) throw Error('拡張子は .unuhi にしてください。')
    await writeFile(
      filePath,
      JSON.stringify({ version: 1, duration: p.duration, cues: p.cues, style: p.style }, null, 2),
    )
    return true
  })
  handle('importFile', async (lang: string) => {
    calm()
    const p = current(),
      isProject = lang === 'project'
    const { filePaths } = await dialog.showOpenDialog(win, {
      title: isProject ? '編集データを開く' : 'SRTを読み込む',
      properties: ['openFile'],
      filters: [{ name: isProject ? 'Unuhi' : 'SRT', extensions: [isProject ? 'unuhi' : 'srt'] }],
    })
    if (!filePaths.length) return null
    if ((await stat(filePaths[0])).size > 16000000) throw Error('ファイルが大きすぎます。')
    const raw = await readFile(filePaths[0], 'utf8')
    if (isProject) {
      const data = JSON.parse(raw)
      if (data.version !== 1 || Math.abs(data.duration - p.duration) > 1000)
        throw Error('動画の長さが元の編集データと一致しません。')
      validate(data, p.duration)
      return { cues: data.cues, style: data.style }
    }
    return { cues: parseSrt(raw, p.duration, lang === 'ja' ? 'ja' : 'en'), style: p.style }
  })
  handle('output', async (formats: Output[]) => {
    idle()
    checkFormats(formats)
    const p = current()
    const parent = await askFolder()
    if (!parent) return null
    const r = await task((job) => exportProject(t, p, formats, parent, job))
    lastFolder = r.folder
    p.exported = Date.now()
    persist()
    return r
  })
  handle('showFolder', async () => {
    if (lastFolder) {
      const err = await shell.openPath(lastFolder)
      if (err) throw Error(err)
    }
  })
  handle('prefs', prefs)
  handle('savePrefs', (raw: unknown) => {
    idle()
    const next = cleanPrefs(raw)
    if (prefs().damaged) renameSync(prefsFile, join(root, 'settings.broken.json'))
    storePrefs(next)
    return next
  })
  handle('update', () => update)
  handle('checkUpdate', () => checkUpdate(true))
  handle('restart', () => {
    idle()
    if (update.state !== 'ready') throw Error('更新の準備ができていません。')
    restarting = true
    autoUpdater.quitAndInstall()
  })
  handle('releases', async () => {
    if (made.page) await shell.openExternal(made.page)
  })
  handle('models', () => inventory(t))
  handle('fetchModel', (id: unknown) => {
    const k = kind(id)
    return task(async (job) => {
      await model(t, k, job)
      return inventory(t)
    })
  })
  handle('removeModel', (id: unknown) => {
    idle()
    discard(t, kind(id))
    return inventory(t)
  })
  handle('showModels', async () => {
    mkdirSync(t.models, { recursive: true })
    const err = await shell.openPath(t.models)
    if (err) throw Error(err)
  })
  handle('license', async () => {
    const err = await shell.openPath(join(__dirname, '../licenses/Qwen.txt'))
    if (err) throw Error(err)
  })
}
function launch() {
  mkdirSync(store, { recursive: true })
  for (const n of readdirSync(root))
    if (/^work-[A-Za-z0-9]{6}$/.test(n)) rmSync(join(root, n), { recursive: true, force: true })
  session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
  win = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 1060,
    minHeight: 710,
    title: 'Unuhi',
    backgroundColor: '#f5f6fa',
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 19, y: 22 },
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  })
  register()
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  win.once('ready-to-show', () => win.show())
  win.on('close', (e) => {
    if (!abort) return
    e.preventDefault()
    if (
      dialog.showMessageBoxSync(win, {
        type: 'question',
        message: batch ? '処理を止めて終了しますか？' : '現在の処理を中止しますか？',
        detail: batch
          ? 'ここまでの結果は保存されます。残りは、次に開いたときにホームから続けられます。'
          : '完了した文字起こしと翻訳は保存されます。中止後にウィンドウを閉じられます。',
        buttons: ['続ける', batch ? '止めて終了' : '処理を中止'],
        defaultId: 0,
        cancelId: 0,
      }) === 1
    ) {
      // The run may have ended while the question was on screen.
      if (!abort) return win.close()
      closing = !!batch
      abort.abort()
    }
  })
  win.webContents.on('render-process-gone', () => {
    abort?.abort()
    app.exit(1)
  })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Unuhi',
        submenu: [
          { role: 'about', label: 'Unuhiについて' },
          { label: '更新を確認…', click: () => openSettings('update') },
          { type: 'separator' },
          { label: '設定…', accelerator: 'CmdOrCtrl+,', click: () => openSettings('') },
          { type: 'separator' },
          { role: 'hide', label: '隠す' },
          { role: 'quit', label: '終了' },
        ],
      },
      {
        label: '編集',
        submenu: [
          { role: 'undo', label: '取り消す' },
          { role: 'redo', label: 'やり直す' },
          { type: 'separator' },
          { role: 'cut', label: '切り取り' },
          { role: 'copy', label: 'コピー' },
          { role: 'paste', label: 'ペースト' },
          { role: 'selectAll', label: 'すべて選択' },
        ],
      },
      {
        label: 'ウインドウ',
        submenu: [
          { role: 'minimize', label: '最小化' },
          { role: 'togglefullscreen', label: 'フルスクリーン' },
          { role: 'close', label: '閉じる' },
        ],
      },
    ]),
  )
  win.loadFile(join(__dirname, '../web/index.html'))
  watchUpdates()
}
function openSettings(tab: string) {
  if (win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.focus()
  win.webContents.send('settings', tab)
}
// The build writes the feed into the app. Development and ad-hoc builds have none.
const made = app.isPackaged ? JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')) : {}
const bundle = resolve(process.execPath, '../../..')
let update: Update = { state: 'idle', version: app.getVersion(), next: '', note: '' },
  asked = false
// Squirrel would download everything first, then fail or ask for an administrator password.
function blocked(): 'none' | 'moved' | 'locked' | '' {
  if (!made.feed) return 'none'
  try {
    for (const path of [bundle, dirname(bundle)]) accessSync(path, constants.W_OK)
    return ''
  } catch {
    return /\/AppTranslocation\/|^\/Volumes\//.test(bundle) ? 'moved' : 'locked'
  }
}
function tell(next: Partial<Update>) {
  update = { ...update, ...next }
  if (win && !win.isDestroyed()) win.webContents.send('update', update)
}
function checkUpdate(manual: boolean) {
  // Checking again after a download makes Electron forget the update that is ready.
  if (['none', 'checking', 'loading', 'ready'].includes(update.state)) return
  const why = blocked()
  if (why) return tell({ state: why })
  if (!manual && !prefs().update) return
  asked = manual
  tell({ state: 'checking', note: '' })
  autoUpdater.checkForUpdates()
}
function watchUpdates() {
  const why = blocked()
  if (why) update.state = why
  if (why === 'none') return
  autoUpdater.on('error', (e) => {
    console.warn('update:', e)
    // A downloaded update is still installed after quitting.
    if (restarting) return app.quit()
    tell(asked ? { state: 'failed', note: String(e?.message || e) } : { state: 'idle' })
  })
  autoUpdater.on('update-available', () => tell({ state: 'loading' }))
  autoUpdater.on('update-not-available', () => tell({ state: 'latest' }))
  autoUpdater.on('update-downloaded', (_e, _notes, name) =>
    tell({ state: 'ready', next: /^\d+\.\d+\.\d+$/.test(name) ? name : '' }),
  )
  autoUpdater.setFeedURL({ url: made.feed, serverType: 'json' })
  setTimeout(() => checkUpdate(false), 10000)
  setInterval(() => checkUpdate(false), 6 * 3600000)
}
if (!test && !app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) {
      win.restore()
      win.focus()
    }
  })
  // During an update Squirrel quits by itself, after it has asked for the restart.
  app.on('window-all-closed', () => restarting || app.quit())
  app.whenReady().then(launch)
}
