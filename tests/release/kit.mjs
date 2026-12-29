// Shared by the checks in this folder. They need macOS and a signed app.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import plist from 'plist'
export { sleep }
export const app = resolve(process.env.UNUHI_APP || 'release/Unuhi-darwin-arm64/Unuhi.app')
export const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe' })
export const attempt = (cmd, args, options = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 60000, ...options })
  return { ok: r.status === 0, text: r.stdout + r.stderr }
}
export const sha = (data) => createHash('sha256').update(data).digest('hex')
export const temp = (name) => mkdtempSync(join(tmpdir(), `unuhi-${name}-`))
export const drop = (dir) => rmSync(dir, { recursive: true, force: true })
export const clone = (from, to) => run('cp', ['-Rc', from, to])
export const files = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true, recursive: true })
        .filter((d) => !d.isDirectory())
        .map((d) => relative(dir, join(d.parentPath, d.name)))
        .sort()
    : []
export const infoOf = (bundle) => plist.parse(readFileSync(join(bundle, 'Contents/Info.plist'), 'utf8'))
export function setInfo(bundle, change) {
  writeFileSync(join(bundle, 'Contents/Info.plist'), plist.build({ ...infoOf(bundle), ...change }))
}
// Who may replace this app: macOS compares an update with this rule.
export const ruleOf = (bundle) => run('codesign', ['-d', '-r-', bundle]).match(/designated => (.+)/)[1]
export const follows = (bundle, rule) =>
  attempt('codesign', ['--verify', '--deep', '--strict', '-R=' + rule, bundle])
// The program without its signature, to compare it with the build it came from.
export function bare(file, dir) {
  const copy = join(dir, 'bare-' + sha(file).slice(0, 12))
  run('cp', [file, copy])
  run('codesign', ['--remove-signature', copy])
  const data = readFileSync(copy)
  rmSync(copy)
  return code(data)
}
// Hash of every section, because removing a signature can leave different padding at the end.
function code(b) {
  const h = createHash('sha256')
  for (let i = 0, at = 32; i < b.readUInt32LE(16); i++) {
    if (b.readUInt32LE(at) === 0x19) {
      const name = b.subarray(at + 8, at + 24).toString()
      const start = Number(b.readBigUInt64LE(at + 40)),
        size = Number(b.readBigUInt64LE(at + 48))
      if (!name.startsWith('__LINKEDIT') && start > 0) h.update(name).update(b.subarray(start, start + size))
      if (start === 0 && size) {
        for (let n = 0, s = at + 72; n < b.readUInt32LE(at + 64); n++, s += 80) {
          const from = b.readUInt32LE(s + 48)
          if (from)
            h.update(b.subarray(s, s + 16)).update(b.subarray(from, from + Number(b.readBigUInt64LE(s + 40))))
        }
      }
    }
    at += b.readUInt32LE(at + 4)
  }
  return h.digest('hex')
}
const port = () =>
  new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const n = s.address().port
      s.close(() => done(n))
    })
  })
// Starts the app with its own data folder and returns a way to talk to its page.
export async function start(bundle, data) {
  const at = await port()
  const child = spawn(
    join(bundle, 'Contents/MacOS/Unuhi'),
    ['--user-data-dir=' + data, '--remote-debugging-port=' + at],
    { stdio: 'ignore' },
  )
  const gone = new Promise((done) => child.once('exit', done))
  try {
    let url
    for (let i = 0; i < 100 && !url; i++) {
      await sleep(200)
      const list = await fetch(`http://127.0.0.1:${at}/json`).then(
        (r) => r.json(),
        () => [],
      )
      url = list.find((t) => t.type === 'page' && t.url.endsWith('/web/index.html'))?.webSocketDebuggerUrl
    }
    if (!url) throw Error('アプリの画面が開きません')
    const socket = new WebSocket(url)
    await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)))
    let id = 0
    const waiting = new Map()
    socket.onmessage = (e) => {
      const m = JSON.parse(e.data)
      waiting.get(m.id)?.(m)
      waiting.delete(m.id)
    }
    const page = (expression) =>
      new Promise((done, fail) => {
        waiting.set(++id, ({ result }) =>
          result?.exceptionDetails || !result
            ? fail(Error(JSON.stringify(result)))
            : done(result.result.value),
        )
        const params = { expression, awaitPromise: true, returnByValue: true }
        socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params }))
      })
    for (let i = 0; i < 50 && (await page('document.readyState + typeof studio')) !== 'completeobject'; i++)
      await sleep(100)
    // SIGTERM lets the app quit normally, which is when a downloaded update is installed.
    const quit = () => (child.kill('SIGTERM'), gone)
    return { page, quit }
  } catch (e) {
    child.kill('SIGKILL')
    throw e
  }
}
