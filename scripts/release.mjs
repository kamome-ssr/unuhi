// npm run release: everything from the version number to a draft on GitHub. Nothing becomes public.
// There is no saved state. Each step looks at the files and is skipped when its result is current,
// so after a failure the same command continues.
// publish.mjs reads the version when it is loaded, so steps after the bump run as new processes.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ready } from './guide.mjs'
import { calm, latest, newer, settle, sha } from './publish.mjs'
if (!process.version.startsWith('v24.')) {
  // The version that the checks and GitHub use.
  if (process.env.UNUHI_RELEASE || spawnSync('fnm', ['--version']).status !== 0) {
    console.error('Node.js 24 で実行してください。今の版: ' + process.version)
    process.exit(1)
  }
  const env = { ...process.env, UNUHI_RELEASE: '1' }
  const r = spawnSync('fnm', ['exec', '--using=24', 'node', import.meta.filename, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env,
  })
  process.exit(r.status ?? 1)
}
const env = { ...process.env, UNUHI_RELEASE: '1' }
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit', env })
const read = (cmd, ...args) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const quiet = (cmd, ...args) => spawnSync(cmd, args, { encoding: 'utf8' })
const json = (f) => JSON.parse(readFileSync(f, 'utf8'))
const version = () => json('package.json').version
const zip = () => resolve(`release/Unuhi-${version()}-mac-arm64.zip`)
const pdf = 'docs/unuhi-guide.pdf',
  rects = 'guide/shots/rects.json',
  proof = '.build/verified'
// The files that this command changes itself. Everything else must be committed first.
const own = ['package.json', 'package-lock.json', 'checksums.json', 'CHANGELOG.md', pdf, 'guide/shots']
const inputs = [
  ...['src', 'web', 'assets', 'licenses', 'LICENSE', 'package.json', 'package-lock.json'],
  ...['build.mjs', 'mac.mjs', 'publish.mjs', 'engines.sh', 'engines.txt', 'entitlements.mac.plist'].map(
    (f) => 'scripts/' + f,
  ),
]
const time = (f) =>
  statSync(f).isDirectory()
    ? Math.max(
        0,
        ...readdirSync(f)
          .filter((n) => n !== '.DS_Store')
          .map((n) => time(join(f, n))),
      )
    : statSync(f).mtimeMs
const stale = (out, ...from) => !existsSync(out) || from.some((f) => time(f) > time(out))
const built = () => !stale(zip(), ...inputs) && json('checksums.json')[version()] === sha(zip())
const need = (ok, text) => {
  if (!ok) throw Error(text)
}
let live, target
function preflight() {
  need(process.platform === 'darwin' && process.arch === 'arm64', 'Apple Silicon の Mac で実行してください。')
  need(
    quiet('gh', 'auth', 'status').status === 0,
    'GitHub にログインしていません。gh auth login を実行してください。',
  )
  need(read('git', 'branch', '--show-current').trim() === 'main', 'main ブランチで実行してください。')
  const other = read(
    'git',
    'status',
    '--porcelain',
    '-uall',
    '--',
    '.',
    ...own.map((f) => ':!' + f),
  ).trimEnd()
  need(!other, '先にコミットしてください。\n' + other)
  read('git', 'fetch', '--quiet', 'origin', 'main')
  need(
    quiet('git', 'merge-base', '--is-ancestor', 'FETCH_HEAD', 'HEAD').status === 0,
    'GitHub に、手元にない変更があります。git pull を実行してください。',
  )
  calm()
  const keys = read('security', 'find-identity', '-v', '-p', 'codesigning').match(
    /"Developer ID Application: /g,
  )
  need(keys, 'Developer ID Application の証明書がキーチェーンにありません。')
  const profile = process.env.KOTO_NOTARY_PROFILE || 'kotonoha-notary'
  need(
    quiet('xcrun', 'notarytool', 'history', '--keychain-profile', profile).status === 0,
    `Apple の公証に接続できません。通信と、キーチェーンの ${profile} を確かめてください。\n` +
      'Apple Developer のサイトで、新しい規約への同意が必要なこともあります。',
  )
  ready()
  live = latest()
  const now = version()
  need(!live || !newer(live, now), `package.json の版（${now}）が、公開中の ${live} より小さくなっています。`)
  target = now === live ? now.replace(/\d+$/, (n) => +n + 1) : now
  try {
    settle(readFileSync('CHANGELOG.md', 'utf8'), target)
  } catch (e) {
    const from = live && read('git', 'log', '-1', '--format=%H', `-S"${live}"`, '--', 'checksums.json').trim()
    const log = from ? read('git', 'log', '--format=・%s', from + '..HEAD').trim() : ''
    throw Error(e.message + (log ? '\n\n前の版からのコミット:\n' + log : ''))
  }
  console.log(`公開中: ${live || 'なし'}　作る版: ${target}`)
}
function bump() {
  if (version() !== target) run('npm', 'version', target, '--no-git-tag-version')
  const log = readFileSync('CHANGELOG.md', 'utf8'),
    done = settle(log, target)
  if (done !== log) writeFileSync('CHANGELOG.md', done)
}
function test() {
  // Reinstalls the tools exactly as package-lock.json records them, checked by hash.
  if (!built()) run('npm', 'ci')
  run('npm', 'run', 'typecheck')
  run('npm', 'test')
}
function build() {
  if (built()) return 'skip'
  run('npm', 'run', 'mac:release')
}
function verify() {
  if (existsSync(proof) && readFileSync(proof, 'utf8') === sha(zip())) return 'skip'
  run('npm', 'run', 'test:update')
  run('npm', 'run', 'test:live')
  writeFileSync(proof, sha(zip()))
}
function guide() {
  if (stale(rects, zip(), 'guide/shoot.mjs')) run('node', 'scripts/guide.mjs', 'shoot')
  else if (stale(pdf, rects, 'guide/pages.cjs', 'guide/pdf.cjs', 'docs/translate-prompt.md'))
    run('node', 'scripts/guide.mjs')
  else return 'skip'
}
function push() {
  run('git', 'add', '--', ...own)
  if (quiet('git', 'diff', '--cached', '--quiet').status !== 0)
    run('git', 'commit', '--quiet', '-m', `${target} の公開の準備: 版、変更点、ハッシュ、ガイド`)
  const head = read('git', 'rev-parse', 'HEAD').trim()
  if (read('git', 'ls-remote', 'origin', 'refs/heads/main').startsWith(head)) return 'skip'
  // Uses the login of gh, so no password is asked for.
  const login = ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential']
  run('git', ...login, 'push', 'origin', 'main')
}
const steps = [
  ['準備の確認', preflight],
  ['版と変更点', bump],
  ['ソースコードのテスト', test],
  ['署名と公証（10〜20分）', build],
  ['配布するファイルのテスト', verify],
  ['かんたんガイド', guide],
  ['コミットと push', push],
  ['GitHub の下書き', () => run('node', 'scripts/publish.mjs', 'draft')],
]
const only = process.argv[2]
if (only && only !== 'check') throw Error('使い方: npm run release。準備の確認だけなら npm run release check')
mkdirSync('.build', { recursive: true })
for (const [i, [name, step]] of steps.entries()) {
  console.log(`\n[${i + 1}/${steps.length}] ${name}`)
  try {
    if (step() === 'skip') console.log('済んでいるので飛ばします。')
  } catch (e) {
    // A failed command has already printed its own reason.
    console.error(
      `\n×「${name}」で止まりました。まだ公開していません。${i ? '' : 'ファイルも変更していません。'}`,
    )
    console.error(e.stderr?.toString() || e.message)
    console.error('直したら、もう一度 npm run release を実行してください。済んだ段階は飛ばします。')
    process.exit(1)
  }
  if (only) process.exit()
}
console.log(`
${target} の下書きができました。まだ公開していません。
  1. 上の下書きのページで、変更点を確かめる
  2. ガイドを確かめる: ${pdf}
  3. よければ公開する: npm run mac:publish`)
if (process.stdout.isTTY) run('open', pdf)
