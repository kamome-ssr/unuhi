// Takes the screenshots of the guide with the development build. Started by scripts/guide.mjs.
//   node guide/shoot.mjs <a|b|c> <work folder> <models folder>
// Every snap() records where the named parts are, and guide/pages.cjs draws the red boxes there.
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { homedir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
const [mode, work, models] = process.argv.slice(2)
const electron = createRequire(import.meta.url)('electron'),
  root = resolve(import.meta.dirname, '..'),
  rects = {},
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  text = JSON.stringify
const port = () =>
  new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const n = s.address().port
      s.close(() => done(n))
    })
  })
async function connect(at, pick) {
  let url
  for (let i = 0; i < 100 && !url; i++) {
    await sleep(200)
    try {
      url = (await (await fetch(`http://127.0.0.1:${at}/json`)).json()).find(pick)?.webSocketDebuggerUrl
    } catch {}
  }
  if (!url) throw Error('アプリを起動できません')
  const socket = new WebSocket(url),
    waiting = new Map()
  let id = 0
  await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)))
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data)
    waiting.get(m.id)?.(m)
    waiting.delete(m.id)
  }
  return (method, params = {}) =>
    new Promise((done, fail) => {
      waiting.set(++id, (m) => (m.error ? fail(Error(m.error.message)) : done(m.result)))
      socket.send(JSON.stringify({ id, method, params }))
    })
}
const run = async (send, expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}
const [web, inspect] = [await port(), await port()]
const child = spawn(electron, [`--inspect=${inspect}`, `--remote-debugging-port=${web}`, root], {
  env: { ...process.env, KOTO_TEST: '1', KOTO_DATA: join(work, 'data-' + mode), KOTO_MODELS: models },
  stdio: ['ignore', 'ignore', openSync(join(work, mode + '.log'), 'w')],
})
let send
const page = (js) => run(send, js)
async function until(js, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (await page(js)) return
  throw Error(`待っても画面が変わりません: ${js}\n画面: ${await page('modal.open ? modal.innerText : ""')}`)
}
// A part is a selector, [selector, words on it], or { all: [parts] } for the area around several.
const locate = (part) => `(() => {
  const find = (p) => {
    if (p.all) {
      const list = p.all.flatMap(find)
      return [list.reduce((a, b) => {
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
        return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }
      })]
    }
    const [selector, words] = [p].flat()
    const found = [...document.querySelectorAll(selector)].filter((e) => !words || e.textContent.includes(words))
    const seen = found.map((e) => e.getBoundingClientRect()).filter((b) => b.width && b.height)
    if (!seen.length) throw Error(selector + (words ? '（' + words + '）' : ''))
    return seen.map((b) => ({ x: b.x, y: b.y, width: b.width, height: b.height }))
  }
  const b = find(${text(part)})[0]
  return [b.x, b.y, b.width, b.height].map(Math.round)
})()`
async function snap(name, parts, wait = 500) {
  await sleep(wait)
  const found = {}
  for (const [key, part] of Object.entries(parts))
    try {
      found[key] = await page(locate(part))
    } catch (e) {
      throw Error(
        `画面写真「${name}」で ${key} が見つかりません: ${e.message.split('\n')[0]}\n` +
          '画面を変えたときは、guide/shoot.mjs の対象と guide/pages.cjs の説明を直してください。',
      )
    }
  // The guide is public, so nothing about this Mac may be visible in it.
  const seen = await page(
    'document.body.innerText + [...document.querySelectorAll("input,textarea")].map((e) => e.value).join("\\n")',
  )
  for (const word of [homedir(), userInfo().username, work])
    if (seen.includes(word)) throw Error(`画面写真「${name}」に、このMacの情報（${word}）が写っています`)
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  await sharp(Buffer.from(data, 'base64'))
    .jpeg({ quality: 88, chromaSubsampling: '4:4:4' })
    .toFile(join(work, 'shots', name + '.jpg'))
  rects[name] = found
  console.log('撮影 ' + name)
}
const click = async (part) => {
  const [x, y, w, h] = await page(locate(part))
  await page(
    `document.elementFromPoint(${x + w / 2}, ${y + h / 2}).closest('button,label,.row,.name').click()`,
  )
}
const drop = async (files) => {
  const data = { items: [], files, dragOperationsMask: 1 }
  for (const type of ['dragEnter', 'dragOver', 'drop'])
    await send('Input.dispatchDragEvent', { type, x: 500, y: 350, data })
}
const button = (words) => ['#mActions button', words],
  box = '#content',
  movies = ['月の観察', 'クレーターの見方', '月の光'].map((n) => join(work, '動画', n + '.mp4'))
// Never start a download: the models must already be there.
async function ready() {
  const { items } = await page('studio.models()')
  const missing = items.filter((m) => ['turbo', 'qwen'].includes(m.id) && m.state !== 'ready')
  if (missing.length) throw Error('撮影に使うモデルがありません: ' + missing.map((m) => m.id).join('、'))
}
const editing = `!document.querySelector('#work').hidden && !modal.open`,
  choosing = `!document.querySelector('#generate').hidden`
const modes = {
  // Before anything was downloaded.
  async a() {
    await snap('home', { drop: '#dropzone', demo: '#demo', gear: '#settings' })
    await click('#settings')
    await until('modal.open')
    await page(`(() => {
      const e = [...content.querySelectorAll('p')].find((x) => x.textContent.includes('保存場所'))
      e.textContent = e.textContent.replace(/保存場所.*/s, '保存場所　~/Library/Application Support/Unuhi/models')
    })()`)
    await snap('models', { box, turbo: ['#get-turbo', 'ダウンロード'], qwen: ['#get-qwen', 'ダウンロード'] })
    await page('modal.close()')
    await drop(movies.slice(0, 1))
    await until(choosing)
    await click(['[data-asr]', '高精度'])
    await snap('create', { asr: '#asr', start: ['#startJob', '字幕を自動作成'] })
  },
  // Making, checking and exporting subtitles.
  async b() {
    await ready()
    await drop(movies)
    await until(`document.querySelectorAll('.lib').length === 3`)
    await until(`document.querySelector('#toast').hidden`)
    await snap('library', {
      add: ['#addMovies', '動画を追加'],
      rows: { all: ['.lib'] },
      make: ['#libBar button', '本の字幕を作成'],
    })
    await page(
      `[...document.querySelectorAll('.lib')].find((r) => r.innerText.includes('月の観察')).querySelector('.name').click()`,
    )
    await until(choosing)
    await click(['[data-asr]', '高精度'])
    await click(['#startJob', '字幕を自動作成'])
    await until(
      `modal.open && /日本語に翻訳中/.test(modal.innerText) && parseInt(modal.innerText.match(/(\\d+)%/)?.[1] || 0) > 30`,
      90000,
    )
    await snap('progress', { box, bar: '#content progress', stop: ['#modal button', '中止'] }, 0)
    await until(editing, 60000)
    await page(`document.querySelectorAll('#list > .row')[1].click()`)
    await until(`document.querySelector('#toast').hidden`)
    await page('document.activeElement.blur()')
    await snap('list', {
      list: '#list',
      player: '#player',
      check: ['#check', '要確認'],
      cap: '#caption',
      ja: '#japanese',
      re: ['#retrans', '再翻訳'],
      exp: ['#export', '書き出す'],
    })
    await click(['#styleTab', 'スタイル'])
    await snap('style', {
      tab: ['#styleTab', 'スタイル'],
      place: { all: [['#stylePane h3', '字幕の位置'], '#stylePane .switch', '#posY', '#valueY'] },
      look: { all: [['#stylePane h3', '全体の文字スタイル'], '.looks', '#size', '#sizeValue'] },
    })
    await click('#listTab')
    await click('#export')
    await until('modal.open')
    await snap('export', { box, options: { all: ['#content .option'] }, go: button('保存先を選択') })
  },
  // Translating with an outside AI.
  async c() {
    await ready()
    await drop(movies.slice(0, 1))
    await until(choosing)
    await click(['[data-asr]', '高精度'])
    await snap('hear', { asr: '#asr', hear: ['#hearOnly', '文字起こしだけ行う'] })
    await click('#hearOnly')
    await until(editing, 60000)
    await click(['#fillEmpty', '空欄を翻訳'])
    await until('modal.open')
    await click(button('外部のAIで'))
    await snap('outside', {
      box,
      copy: ['#outCopy', 'コピー'],
      paste: ['#outPaste', 'コピーした返答を取り込む'],
    })
    await page('modal.close()')
    await click('#export')
    await until('modal.open')
    await page(
      `document.querySelectorAll('[name=format]').forEach((e) => { if (e.checked !== (e.value === 'en')) e.click() })`,
    )
    await snap('exporten', { box, en: ['#content .option', '英語の原文（SRT）'] })
    await page('modal.close()')
    await click(['#files', 'ファイル'])
    await until('modal.open')
    await snap('filemenu', { box, ja: ['#menu-ja', '日本語のSRTを読み込む'] })
  },
}
try {
  mkdirSync(join(work, 'shots'), { recursive: true })
  send = await connect(web, (t) => t.type === 'page')
  const main = await connect(inspect, () => true)
  await until(
    `document.readyState === 'complete' && !!document.querySelector('#hero') && !document.querySelector('#hero').hidden`,
  )
  await run(
    main,
    `process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].setSize(1240, 800)`,
  )
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1240,
    height: 800,
    deviceScaleFactor: 2,
    mobile: false,
  })
  await modes[mode]()
  writeFileSync(join(work, `rects-${mode}.json`), JSON.stringify(rects))
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
} finally {
  const gone = new Promise((r) => child.once('exit', r))
  if (child.exitCode === null) child.kill()
  await Promise.race([gone, sleep(4000)])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  process.exit()
}
