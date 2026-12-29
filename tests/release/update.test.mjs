// Offers real and fake updates to a copy of the app and looks at what gets installed.
// The copy has its own bundle id, so the installed Unuhi and its data are never touched.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app, clone, drop, follows, infoOf, ruleOf, run, setInfo, sha, sleep, start, temp } from './kit.mjs'

const id = 'studio.unuhi.updatetest',
  dir = temp('update'),
  feed = join(dir, 'feed'),
  caches = [id, id + '.ShipIt'].map((n) => join(homedir(), 'Library/Caches', n))
const developer = run('security', ['find-identity', '-v', '-p', 'codesigning']).match(
  /([0-9A-F]{40}) "Developer ID Application: /,
)?.[1]
const sign = (bundle, identity) =>
  run('codesign', [
    ...['--force', '--sign', identity, '--timestamp=none', '--options', 'runtime'],
    ...['--entitlements', 'scripts/entitlements.mac.plist', bundle],
  ])
let base
before(() => {
  assert.ok(developer, 'Developer ID Application 証明書が必要です')
  mkdirSync(feed)
  base = make('base', '1.0.0')
})
after(() => [dir, ...caches].forEach(drop))

function make(name, version, { identity = developer, bundle = id } = {}) {
  const folder = join(dir, name),
    path = join(folder, 'Unuhi.app'),
    settings = join(path, 'Contents/Resources/app/package.json')
  mkdirSync(folder)
  clone(app, path)
  const data = JSON.parse(readFileSync(settings, 'utf8'))
  writeFileSync(settings, JSON.stringify({ ...data, version, feed: `file://${feed}/releases.json` }))
  setInfo(path, { CFBundleIdentifier: bundle, CFBundleShortVersionString: version, CFBundleVersion: version })
  sign(path, identity)
  return path
}
function offer(bundle, version, change = {}) {
  const zip = join(feed, 'update.zip')
  drop(zip)
  run('ditto', ['-c', '-k', '--zlibCompressionLevel', '1', '--keepParent', bundle, zip])
  const updateTo = {
    version,
    name: version,
    url: 'file://' + zip,
    sha256: sha(readFileSync(zip)),
    size: statSync(zip).size,
    ...change,
  }
  writeFileSync(
    join(feed, 'releases.json'),
    JSON.stringify({ currentRelease: version, releases: [{ version, updateTo }] }),
  )
}
// Runs the installed copy, lets it look for the update, quits it, and returns what is installed then.
async function install(name) {
  const home = join(dir, name),
    path = join(home, 'Unuhi.app')
  caches.forEach(drop)
  mkdirSync(home)
  clone(base, path)
  const { page, quit } = await start(path, join(dir, name + '-data'))
  let state
  try {
    await page('studio.checkUpdate()')
    for (let i = 0; i < 150; i++) {
      state = await page('studio.update()')
      if (!['idle', 'checking', 'loading'].includes(state.state)) break
      await sleep(200)
    }
  } finally {
    await quit()
  }
  const version = () => infoOf(path).CFBundleShortVersionString
  // A real update is swapped in shortly after quitting. A fake one gets the same time to do so.
  for (let i = 0; i < 40 && version() === '1.0.0'; i++) await sleep(200)
  assert.ok(follows(path, ruleOf(base)).ok, '入っているアプリの署名が無効です')
  return { state: state.state, note: state.note, version: version() }
}

test('同じ開発者が署名した新しい版は入る', async () => {
  offer(make('real', '1.0.1'), '1.0.1')
  const r = await install('takes-real')
  assert.deepEqual([r.state, r.version], ['ready', '1.0.1'], r.note)
})
const refused = async (name) => {
  const r = await install(name)
  assert.deepEqual([r.state, r.version], ['failed', '1.0.0'], r.note)
  return r.note
}
test('別の署名を付けた偽物は入らない', async () => {
  offer(make('fake', '1.0.1', { identity: '-' }), '1.0.1')
  assert.match(await refused('refuses-fake'), /signature|署名|requirement/i)
})
test('署名のあとに書き換えたものは入らない', async () => {
  const path = make('changed', '1.0.1')
  appendFileSync(join(path, 'Contents/Resources/app/dist/main.cjs'), '\n// changed')
  offer(path, '1.0.1')
  assert.match(await refused('refuses-changed'), /signature|署名|sealed|resource/i)
})
test('同じ開発者の別のアプリは入らない', async () => {
  offer(make('other', '1.0.1', { bundle: 'studio.unuhi.other' }), '1.0.1')
  await refused('refuses-other')
})
test('案内と中身が違うファイルは入らない', async () => {
  offer(make('swapped', '1.0.1'), '1.0.1', { sha256: '0'.repeat(64) })
  await refused('refuses-swapped')
})
