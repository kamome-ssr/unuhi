// Keeps the promises of the security review. Runs with every "npm test", without a built app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { probe } from '../src/media'
import { model, specs, type Job, type Tools } from '../src/runtime'
import { defaults, toAss, type Project } from '../src/subtitles'

const read = (file: string) => readFileSync(file, 'utf8')
const job: Job = { signal: new AbortController().signal, progress: () => {} }
const folder = () => mkdtemp(join(tmpdir(), 'unuhi-test-'))
const tidy = (dir: string) => rm(dir, { recursive: true, force: true })

test('改ざんされたモデルは保存しない', async () => {
  const dir = await folder(),
    actual = globalThis.fetch,
    original = specs.small
  try {
    specs.small = { ...original, file: 'dummy', size: 4, sha: '0'.repeat(64) }
    let calls = 0
    globalThis.fetch = async () => (calls++, new Response('evil'))
    await assert.rejects(model({ models: dir } as Tools, 'small', job), /チェックサムが一致しません/)
    assert.equal(calls, 3)
    assert.deepEqual(await readdir(dir), [])
  } finally {
    globalThis.fetch = actual
    specs.small = original
    await tidy(dir)
  }
})
test('モデルは、版とハッシュを固定して取得する', () => {
  for (const m of Object.values(specs)) {
    assert.match(m.rev, /^[0-9a-f]{40}$/)
    assert.match(m.sha, /^[0-9a-f]{64}$/)
  }
})
test('アプリの通信先を増やしていない', () => {
  const urls = ['main', 'media', 'preload', 'runtime', 'subtitles', 'ui'].flatMap(
    (f) => read(`src/${f}.ts`).match(/\b(?:https?|wss?):\/\/[^/'"`\s]+/g) || [],
  )
  assert.deepEqual([...new Set(urls)].sort(), ['http://127.0.0.1:${port}', 'https://huggingface.co'])
})
test('画面を Node.js と外部から切り離している', () => {
  const main = read('src/main.ts')
  for (const line of [
    'contextIsolation: true',
    'sandbox: true',
    'nodeIntegration: false',
    'webSecurity: true',
  ])
    assert.ok(main.includes(line), line)
  assert.match(main, /setPermissionRequestHandler\(\(_wc, _p, cb\) => cb\(false\)\)/)
  assert.match(main, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/)
  const policy = read('web/index.html').match(/default-src[^"]+/)![0]
  for (const rule of ["default-src 'none'", "script-src 'self'", "connect-src 'none'", "form-action 'none'"])
    assert.ok(policy.split(/;\s*/).includes(rule), rule)
})
test('字幕の文から、焼き込みの命令を入れられない', () => {
  const text = '{\\p1}\\N{\\fnEvil}\nDialogue: 0'
  const p = { width: 1280, height: 720, style: defaults(), cues: [{ start: 0, end: 4000, en: '', ja: text }] }
  const events = toAss(p as unknown as Project)
    .split('[Events]')[1]
    .split('\n')
    .filter((l) => l.startsWith('Dialogue'))
  for (const l of events) assert.doesNotMatch(l.replace(/^[^{]*\{[^}]*\}/, ''), /[{}\\]/)
})
test('ビルドに使う部品は、出どころとハッシュを固定している', () => {
  const { packages } = JSON.parse(read('package-lock.json'))
  for (const [name, p] of Object.entries<any>(packages)) {
    if (!name) continue
    assert.match(p.resolved, /^https:\/\/registry\.npmjs\.org\//, name)
    assert.match(p.integrity, /^sha512-/, name)
  }
  assert.equal(Object.keys(JSON.parse(read('package.json')).dependencies || {}).length, 0)
  const sources = read('scripts/mac.mjs') + read('scripts/engines.sh')
  const hosts = sources.match(/https:\/\/[^\s'"]+/g)!.map((u) => u.split('/').slice(2, 4).join('/'))
  assert.deepEqual([...new Set(hosts)].sort(), [
    'download.savannah.gnu.org/releases',
    'ffmpeg.org/releases',
    'github.com/electron',
    'github.com/fribidi',
    'github.com/ggml-org',
    'github.com/harfbuzz',
    'github.com/libass',
  ])
  const tools = read('scripts/engines.txt').trim().split('\n')
  for (const l of tools) assert.match(l, /^[a-z]+==[\d.]+ --hash=sha256:[0-9a-f]{64}$/)
  for (const f of readdirSync('.github/workflows'))
    for (const [, ref] of read('.github/workflows/' + f).matchAll(/uses: \S+@(\S+)/g))
      assert.match(ref, /^[0-9a-f]{40}$/, f)
})

const engine = (name: string) => resolve('engines', name)
const t = { ffprobe: engine('ffprobe') } as Tools
test(
  '動画に見せかけたファイルから、別のファイルや通信先を開かない',
  { skip: !existsSync(t.ffprobe) },
  async () => {
    const dir = await folder()
    let visits = 0
    const server = createServer((_q, r) => (visits++, r.end()))
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.mp4`,
        real = join(dir, 'real.mp4')
      await copyFile('assets/moon.mp4', real)
      assert.equal((await probe(t, real, job)).duration, 20000)
      const hls = (target: string) =>
        `#EXTM3U\n#EXT-X-TARGETDURATION:20\n#EXTINF:20,\n${target}\n#EXT-X-ENDLIST\n`
      const fakes = [
        'ffconcat version 1.0\nfile real.mp4\n',
        `ffconcat version 1.0\nfile '${real}'\n`,
        `ffconcat version 1.0\nfile '${url}'\n`,
        hls('file://' + real),
        hls(url),
        `v=0\no=- 0 0 IN IP4 127.0.0.1\ns=x\nc=IN IP4 127.0.0.1\nt=0 0\nm=video 5004 RTP/AVP 96\na=rtpmap:96 H264/90000\n`,
      ]
      for (const [i, text] of fakes.entries())
        for (const type of ['mp4', 'mkv']) {
          const file = join(dir, `fake-${i}.${type}`)
          await writeFile(file, text)
          await assert.rejects(probe(t, file, job))
        }
      assert.equal(visits, 0)
    } finally {
      server.close()
      await tidy(dir)
    }
  },
)
