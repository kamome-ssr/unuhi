// Checks the built app itself: who signed it, what is inside, and what it refuses to do.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { FuseV1Options, getCurrentFuseWire } from '@electron/fuses'
import plist from 'plist'
import {
  app,
  attempt,
  bare,
  clone,
  drop,
  files,
  follows,
  infoOf,
  ruleOf,
  run,
  sha,
  start,
  temp,
} from './kit.mjs'

const dir = temp('app'),
  inside = join(app, 'Contents/Resources/app'),
  engines = join(app, 'Contents/Resources/engines')
after(() => drop(dir))

test('Developer ID で署名され、中身がすべて署名と一致する', () => {
  run('codesign', ['--verify', '--deep', '--strict', app])
  const text = attempt('codesign', ['-dvv', app]).text
  assert.match(text, /Authority=Developer ID Application: /)
  assert.match(text, /flags=0x10000\(runtime\)/)
  assert.match(ruleOf(app), /identifier "studio\.unuhi\.subtitles" and anchor apple generic .*subject\.OU\]/)
})

test('必要な権限だけを持つ', () => {
  const rights = plist.parse(run('codesign', ['-d', '--entitlements', '-', '--xml', app]))
  assert.deepEqual(rights, { 'com.apple.security.cs.allow-jit': true })
  const info = infoOf(app)
  assert.deepEqual(
    Object.keys(info).filter((k) => k.endsWith('UsageDescription') || k === 'NSAppTransportSecurity'),
    [],
  )
  assert.equal(info.ElectronSquirrelPreventDowngrades, true)
})

test('開発用の機能がオフになっている', async () => {
  const wire = await getCurrentFuseWire(join(app, 'Contents/MacOS/Unuhi'))
  for (const name of ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments'])
    assert.equal(String.fromCharCode(wire[FuseV1Options[name]]), '0', name)
})

test('ほかのプログラムを Unuhi として動かせない', () => {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  const script = join(dir, 'other.js')
  writeFileSync(script, "console.log('NODE-IS-RUNNING')")
  const args = [script, '--user-data-dir=' + join(dir, 'node')]
  const r = attempt(join(app, 'Contents/MacOS/Unuhi'), args, { env, timeout: 6000, killSignal: 'SIGKILL' })
  assert.doesNotMatch(r.text, /NODE-IS-RUNNING/)
})

test('どのファイルを書き換えても、署名の検査で見つかる', () => {
  const targets = ['app/dist/main.cjs', 'app/package.json', 'engines/ffmpeg', 'engines/llama/llama-server']
  for (const [i, target] of targets.entries()) {
    const copy = join(dir, `changed-${i}.app`)
    clone(app, copy)
    appendFileSync(join(copy, 'Contents/Resources', target), ' ')
    assert.equal(follows(copy, ruleOf(app)).ok, false, target)
    drop(copy)
  }
  const copy = join(dir, 'added.app')
  clone(app, copy)
  appendFileSync(join(copy, 'Contents/Resources/app/dist/extra.cjs'), '1')
  assert.equal(follows(copy, ruleOf(app)).ok, false, 'ファイルの追加')
})

test('アプリの中身が、手元のソースコードから作ったものと同じ', () => {
  assert.deepEqual(readdirSync(inside).sort(), ['assets', 'dist', 'licenses', 'package.json', 'web'])
  for (const part of ['dist', 'web', 'assets']) {
    const skip = (f) => !f.endsWith('.DS_Store')
    assert.deepEqual(files(join(inside, part)).filter(skip), files(part).filter(skip), part)
    for (const f of files(part).filter(skip))
      assert.equal(sha(readFileSync(join(inside, part, f))), sha(readFileSync(join(part, f))), f)
  }
})

test('同梱のプログラムが、公式のソースと公式の配布物から作ったものと同じ', () => {
  const llama = files('.build/cache/llama').filter((f) => existsSync(join(engines, 'llama', f)))
  const pairs = [
    ...['ffmpeg', 'ffprobe', 'whisper-cli'].map((f) => [f, join('.build/engines/out', f)]),
    ...llama.map((f) => [join('llama', f), join('.build/cache/llama', f)]),
  ]
  assert.deepEqual(files(engines), pairs.map(([f]) => f).sort())
  for (const [f, origin] of pairs) assert.equal(bare(join(engines, f), dir), bare(origin, dir), f)
})

test('FFmpeg は通信とプレイリストに対応しない', () => {
  const list = (what) => attempt(join(engines, 'ffmpeg'), ['-hide_banner', '-' + what]).text
  assert.deepEqual(
    list('protocols')
      .match(/^ {2}\w+$/gm)
      .map((s) => s.trim()),
    ['file', 'pipe', 'file', 'pipe'],
  )
  assert.doesNotMatch(list('demuxers'), /^ D +(concat|hls|dash|imf|image2|sdp|rtsp|rtp) /m)
  assert.match(list('buildconf'), /--disable-gpl[\s\S]*--disable-nonfree[\s\S]*--disable-network/)
})

test('作った人の名前やフォルダの場所が入っていない', () => {
  const { username, homedir } = userInfo()
  for (const root of [inside, engines])
    for (const f of files(root)) {
      const data = readFileSync(join(root, f))
      assert.ok(!data.includes(homedir), f + ' にホームフォルダの場所があります')
      if (username.length > 4) assert.ok(!data.includes(username), f + ' にユーザー名があります')
    }
})

test('画面から、通信・別の窓・範囲外のファイルに届かない', async () => {
  const { page, quit } = await start(app, join(dir, 'page'))
  try {
    const failed = (code) => page(`Promise.resolve().then(() => ${code}).then(() => 'できた', () => '拒否')`)
    assert.equal(await failed("fetch('https://example.com')"), '拒否')
    assert.equal(await failed("studio.previous('../../settings')"), '拒否')
    assert.equal(await failed("studio.remove(['../settings'])"), '拒否')
    assert.equal(await failed('navigator.mediaDevices.getUserMedia({ audio: true })'), '拒否')
    assert.equal(await page("String(window.open('https://example.com'))"), 'null')
    assert.equal(await page('typeof require + typeof process'), 'undefinedundefined')
    const inline = "const s = document.createElement('script'); s.textContent = 'window.hit = 1'"
    assert.equal(
      await page(`(() => { ${inline}; document.body.append(s); return typeof hit })()`),
      'undefined',
    )
  } finally {
    await quit()
  }
})
