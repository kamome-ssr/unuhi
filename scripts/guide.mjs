// Makes docs/unuhi-guide.pdf.
//   npm run guide         from the pictures in guide/shots, after changing the words
//   npm run guide shoot   takes the pictures again first (npm run release does this)
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
const out = resolve('.build/guide'),
  work = join(out, 'work'),
  shots = resolve('guide/shots'),
  pdf = resolve('docs/unuhi-guide.pdf'),
  ffmpeg = resolve('engines/ffmpeg'),
  library = join(homedir(), 'Library/Application Support/Unuhi/models')
// The same files as in src/runtime.ts. tests/docs.test.ts compares them.
export const models = { 'ggml-large-v3-turbo-q5_0.bin': 574041195, 'Qwen3.5-2B-Q4_K_M.gguf': 1280835840 }
const speech = [
  'Tonight, we are going to look at the Moon.',
  'The Moon does not make its own light.',
  'It reflects light from the Sun.',
  'Look closely at the edge of the shadow.',
  'You can see the shapes of the craters there.',
].join(' [[slnc 500]] ')
export function ready() {
  for (const [name, size] of Object.entries(models))
    if (statSync(join(library, name), { throwIfNoEntry: false })?.size !== size)
      throw Error(
        'ガイドの撮影に使うモデルがありません: ' +
          name +
          '\nUnuhi の「設定」→「モデル管理」で、「高精度モデル」と「翻訳」をダウンロードしてください。',
      )
  if (!execFileSync('say', ['-v', '?'], { encoding: 'utf8' }).includes('Samantha'))
    throw Error(
      '英語の読み上げ音声 Samantha がありません。「システム設定」→「アクセシビリティ」→「読み上げコンテンツ」で追加してください。',
    )
}
function shoot(mode, folder) {
  return new Promise((done, fail) => {
    const p = spawn(process.execPath, ['guide/shoot.mjs', mode, work, folder], {
      stdio: ['ignore', 'inherit', 'pipe'],
    })
    let text = ''
    p.stderr.on('data', (d) => (text += d))
    p.on('exit', (code) => (code ? fail(Error(text.trim() || '撮影に失敗しました')) : done()))
  })
}
// Pictures of work in progress depend on timing, so one more try is allowed.
async function patient(mode, folder) {
  try {
    await shoot(mode, folder)
  } catch (e) {
    console.log(`撮影 ${mode} をやり直します: ${e.message}`)
    rmSync(join(work, 'data-' + mode), { recursive: true, force: true })
    await shoot(mode, folder)
  }
}
async function pictures() {
  ready()
  if (!existsSync(ffmpeg)) throw Error('engines/ がありません。先に npm run mac を実行してください。')
  execFileSync('npm', ['run', '--silent', 'build'], { stdio: 'inherit' })
  rmSync(work, { recursive: true, force: true })
  const linked = join(work, 'models'),
    none = join(work, 'none'),
    movies = join(work, '動画')
  for (const d of [linked, none, movies]) mkdirSync(d, { recursive: true })
  // Only links: whatever the app does with this folder, the real models stay.
  for (const name of Object.keys(models)) symlinkSync(join(library, name), join(linked, name))
  const voice = join(work, 'voice.aiff'),
    first = join(movies, '月の観察.mp4')
  execFileSync('say', ['-v', 'Samantha', '-r', '165', '-o', voice, speech])
  const streams = ['-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-shortest']
  execFileSync(ffmpeg, ['-v', 'error', '-i', 'assets/moon.mp4', '-i', voice, ...streams, first])
  for (const n of ['クレーターの見方', '月の光']) copyFileSync(first, join(movies, n + '.mp4'))
  await patient('a', none)
  await patient('b', linked)
  await patient('c', linked)
  const old = existsSync(join(shots, 'rects.json')) ? read(join(shots, 'rects.json')) : {},
    now = Object.assign({}, ...['a', 'b', 'c'].map((m) => read(join(work, `rects-${m}.json`))))
  rmSync(shots, { recursive: true, force: true })
  cpSync(join(work, 'shots'), shots, { recursive: true })
  writeFileSync(join(shots, 'rects.json'), JSON.stringify(now, null, 1) + '\n')
  rmSync(work, { recursive: true, force: true })
  return Object.keys(now).filter((name) =>
    Object.entries(now[name]).some(
      ([key, area]) => !old[name]?.[key] || area.some((v, i) => Math.abs(v - old[name][key][i]) >= 16),
    ),
  )
}
const read = (f) => JSON.parse(readFileSync(f, 'utf8'))
function print() {
  const electron = createRequire(import.meta.url)('electron')
  const r = spawnSync(electron, ['guide/pdf.cjs'], { encoding: 'utf8', timeout: 60000 })
  if (r.status !== 0)
    throw Error('ガイドの PDF を作れません\n' + (r.stderr || '').replace(/^\[.*(ERROR|WARNING).*\n?/gm, ''))
  const html = readFileSync(join(out, 'guide.html'), 'utf8').replace(/<base [^>]*>/, ''),
    made = readFileSync(join(out, 'guide.pdf'))
  for (const word of [homedir(), userInfo().username])
    if (html.includes(word) || made.includes(word))
      throw Error('ガイドに、このMacの情報が入っています: ' + word)
  copyFileSync(join(out, 'guide.pdf'), pdf)
  return read(join(out, 'report.json'))
}
if (import.meta.main) {
  const [job] = process.argv.slice(2)
  if (job && job !== 'shoot') throw Error('使い方: npm run guide または npm run guide shoot')
  try {
    const moved = job ? await pictures() : [],
      { count, used } = print(),
      pages = [...new Set(moved.flatMap((name) => used[name] || []))].sort((a, b) => a - b)
    console.log(`ガイドを作りました: docs/unuhi-guide.pdf（${count}ページ）`)
    if (pages.length) console.log(`前回から赤い枠の位置が変わったページ: ${pages.join('、')}`)
    if (process.stdout.isTTY && !process.env.UNUHI_RELEASE) execFileSync('open', [pdf])
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
