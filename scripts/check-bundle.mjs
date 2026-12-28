import fs from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import plist from 'plist'
const app = process.argv[2] || 'release/Unuhi-darwin-arm64/Unuhi.app'
const team = process.argv[3] // Optional: require this Developer ID team and Hardened Runtime.
const top = join(app, 'Contents')
const info = plist.parse(fs.readFileSync(join(top, 'Info.plist'), 'utf8'))
assert.equal(info.CFBundleExecutable, 'Unuhi')
for (const f of [
  'Resources/app/dist/ui.js',
  'Resources/app/dist/main.cjs',
  'Resources/app/dist/preload.cjs',
  'Resources/app/assets/moon.mp4',
  'Resources/app/assets/BIZUDGothic-Bold.ttf',
  'Resources/engines/ffmpeg',
  'Resources/engines/ffprobe',
  'Resources/engines/llama/llama-server',
  'Resources/engines/whisper-cli',
  'MacOS/Unuhi',
])
  assert.ok(fs.existsSync(join(top, f)), f)
const checked = new Set()
let executables = 0,
  links = 0,
  resources = 0,
  pages = 0
const digest = (b) => createHash('sha256').update(b).digest()
for (const file of fs.readdirSync(top, { withFileTypes: true, recursive: true })) {
  const f = join(file.parentPath, file.name)
  if (file.isSymbolicLink()) {
    assert.ok(fs.existsSync(f), f)
    links++
    continue
  }
  if (!file.isFile() || checked.has(fs.realpathSync(f))) continue
  checked.add(fs.realpathSync(f))
  if (file.name === 'CodeResources' && basename(file.parentPath) === '_CodeSignature') {
    const info = plist.parse(fs.readFileSync(f, 'utf8'))
    for (const [n, v] of Object.entries(info.files2 || {})) {
      const path = join(dirname(file.parentPath), n)
      if (v.hash2) {
        assert.deepEqual(digest(fs.readFileSync(path)), v.hash2, path)
        resources++
      }
    }
  }
  if (!(fs.statSync(f).mode & 0o111)) continue
  const b = fs.readFileSync(f)
  if (b.length < 32 || b.readUInt32LE(0) !== 0xfeedfacf) continue
  assert.equal(b.readUInt32LE(4), 0x100000c, f)
  let sig = -1
  for (let i = 0, at = 32; i < b.readUInt32LE(16); i++) {
    const cmd = b.readUInt32LE(at)
    if (cmd === 29) sig = b.readUInt32LE(at + 8)
    if (cmd === 50) assert.ok(b.readUInt32LE(at + 12) <= 0xd0300, 'deployment target > 13.3 ' + f)
    if (cmd === 12 && f.includes('/engines/')) {
      const start = at + b.readUInt32LE(at + 8)
      const dep = b.subarray(start, b.indexOf(0, start)).toString()
      if (!dep.startsWith('/usr/lib/') && !dep.startsWith('/System/Library/'))
        assert.ok(fs.existsSync(join(file.parentPath, basename(dep))), dep)
    }
    at += b.readUInt32LE(at + 4)
  }
  assert.ok(sig > 0, f)
  assert.equal(b.readUInt32BE(sig), 0xfade0cc0)
  const cd = sig + b.readUInt32BE(sig + 16)
  assert.equal(b.readUInt32BE(cd), 0xfade0c02)
  if (team) {
    const flags = b.readUInt32BE(cd + 12)
    assert.ok(!(flags & 0x2) && flags & 0x10000, 'ad-hoc or no Hardened Runtime ' + f)
    assert.ok(b.readUInt32BE(cd + 8) >= 0x20200, f)
    const at = cd + b.readUInt32BE(cd + 48)
    assert.ok(at > cd, 'no team ' + f)
    assert.equal(b.subarray(at, b.indexOf(0, at)).toString(), team, f)
  }
  const hashes = cd + b.readUInt32BE(cd + 16),
    count = b.readUInt32BE(cd + 28),
    limit = b.readUInt32BE(cd + 32)
  const len = b[cd + 36],
    size = 2 ** b[cd + 39]
  assert.equal(len, 32)
  assert.equal(limit, sig, f)
  assert.equal(count, Math.ceil(limit / size))
  for (let i = 0; i < count; i++) {
    const page = b.subarray(i * size, Math.min((i + 1) * size, limit))
    assert.ok(
      digest(page).equals(b.subarray(hashes + i * len, hashes + (i + 1) * len)),
      f + ' code page ' + i,
    )
    pages++
  }
  executables++
}
assert.ok(executables >= 28 && links >= 12 && resources > 30)
console.log({ executables, links, resources, pages, version: info.CFBundleShortVersionString })
