import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, existsSync, rmSync, statSync } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  type Cue,
  type ModelInfo,
  type Models,
  type Prefs,
  type Progress,
  type Term,
  clamp,
  finder,
} from './subtitles'

export type Tools = {
  ffmpeg: string
  ffprobe: string
  whisper: string
  llama: string
  models: string
  font: string
  root: string
}
export type Job = { signal: AbortSignal; progress: (p: Progress) => void }
export const specs = {
  small: {
    repo: 'ggerganov/whisper.cpp',
    rev: '5359861c739e955e79d9a303bcbc70fb988958b1',
    file: 'ggml-small.en-q5_1.bin',
    size: 190098681,
    sha: 'bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30',
  },
  turbo: {
    repo: 'ggerganov/whisper.cpp',
    rev: '5359861c739e955e79d9a303bcbc70fb988958b1',
    file: 'ggml-large-v3-turbo-q5_0.bin',
    size: 574041195,
    sha: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
  },
  qwen: {
    repo: 'unsloth/Qwen3.5-2B-GGUF',
    rev: 'f6d5376be1edb4d416d56da11e5397a961aca8ae',
    file: 'Qwen3.5-2B-Q4_K_M.gguf',
    size: 1280835840,
    sha: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
  },
}
export type Model = keyof typeof specs
const sizeOf = (file: string) => statSync(file, { throwIfNoEntry: false })?.size || 0
export function needed(t: Tools, k: Model) {
  const m = specs[k]
  return sizeOf(join(t.models, m.file)) === m.size ? 0 : m.size
}
async function hash(file: string, signal: AbortSignal) {
  const h = createHash('sha256')
  for await (const part of createReadStream(file, { signal })) h.update(part)
  return h.digest('hex')
}
const verified = new Map<string, string>()
export function kind(raw: unknown): Model {
  if (typeof raw !== 'string' || !Object.hasOwn(specs, raw)) throw Error('モデルが無効です。')
  return raw as Model
}
export function inventory(t: Tools): Models {
  const items = (Object.keys(specs) as Model[]).map((id): ModelInfo => {
    const m = specs[id],
      file = join(t.models, m.file)
    const have = sizeOf(file),
      disk = have + sizeOf(file + '.part')
    return { id, size: m.size, disk, state: have === m.size ? 'ready' : disk ? 'partial' : 'none' }
  })
  return { folder: t.models, items }
}
// Synchronous on purpose: nothing can start using the file between the idle check and the removal.
export function discard(t: Tools, k: Model) {
  const file = join(t.models, specs[k].file)
  try {
    for (const f of [file, file + '.part']) rmSync(f, { force: true })
  } catch (e: any) {
    throw Error('モデルを削除できませんでした。保存場所を確認してください。(' + (e.code || e.message) + ')')
  }
  verified.delete(file)
}
export async function model(t: Tools, k: Model, job: Job) {
  const m = specs[k],
    dest = join(t.models, m.file),
    tmp = dest + '.part',
    title = k === 'qwen' ? '翻訳' : '文字起こし'
  const { signal, progress } = job
  await mkdir(t.models, { recursive: true })
  if (!needed(t, k)) {
    const stamp = String(statSync(dest).mtimeMs)
    if (verified.get(dest) === stamp) return dest
    progress({ stage: title + 'モデルを確認中', detail: m.file, fraction: 0 })
    if ((await hash(dest, signal)) === m.sha) {
      verified.set(dest, stamp)
      return dest
    }
    await rm(dest)
  }
  const mb = (n: number) => Math.round(n / 1000000) + ' MB'
  for (let i = 0; i < 3; i++) {
    signal.throwIfAborted()
    try {
      let at = sizeOf(tmp)
      if (at > m.size) {
        await rm(tmp)
        at = 0
      }
      let last = 0
      const update = () =>
        progress({
          stage: title + 'モデルをダウンロード中',
          detail: mb(at) + ' / ' + mb(m.size) + '　・　初回のみ',
          fraction: at / m.size,
        })
      update()
      if (at < m.size) {
        const timeout = new AbortController()
        let clock = setTimeout(() => timeout.abort(), 90000)
        try {
          const r = await fetch(`https://huggingface.co/${m.repo}/resolve/${m.rev}/${m.file}`, {
            headers: at ? { Range: `bytes=${at}-` } : {},
            signal: AbortSignal.any([signal, timeout.signal]),
          })
          if (!r.ok || !r.body) throw Error('HTTP ' + r.status)
          if (r.status === 206 && !r.headers.get('content-range')?.startsWith(`bytes ${at}-`))
            throw Error('再開位置が一致しません。')
          if (r.status !== 206) at = 0
          const handle = await open(tmp, at ? 'a' : 'w', 0o600)
          try {
            for await (const b of r.body as any) {
              signal.throwIfAborted()
              clock.refresh()
              if (at + b.length > m.size) throw Error('サイズが一致しません。')
              await handle.writeFile(b)
              at += b.length
              if (Date.now() - last > 180) {
                update()
                last = Date.now()
              }
            }
          } finally {
            await handle.close()
          }
        } finally {
          clearTimeout(clock)
        }
      }
      if (sizeOf(tmp) !== m.size) throw Error('未完了')
      progress({
        stage: title + 'モデルを確認中',
        detail: 'ダウンロードしたデータを検証しています',
        fraction: 1,
      })
      if ((await hash(tmp, signal)) !== m.sha) {
        await rm(tmp)
        throw Error('チェックサムが一致しません。')
      }
      await rename(tmp, dest)
      verified.set(dest, String(statSync(dest).mtimeMs))
      return dest
    } catch (err: any) {
      signal.throwIfAborted()
      if (err.code === 'ENOSPC') throw Error('モデルの保存に必要な空き容量がありません。')
      if (i === 2)
        throw Error(
          title +
            'モデルを取得できません。ネット接続と空き容量を確認し、再開してください。(' +
            err.message +
            ')',
        )
      await delay(1000 * (i + 1), undefined, { signal })
    }
  }
  throw Error('モデルを読み込めません。')
}
export function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }, 2200)
  timer.unref()
  child.once('close', () => clearTimeout(timer))
}
export async function run(
  bin: string,
  args: string[],
  job: Job,
  opts: { cwd?: string; onData?: (text: string) => void; label?: string } = {},
) {
  job.signal.throwIfAborted()
  return new Promise<{ out: string; log: string }>((resolve, reject) => {
    const child = spawn(bin, args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const abort = () => stop(child)
    job.signal.addEventListener('abort', abort, { once: true })
    let out = '',
      log = ''
    child.stdout.setEncoding('utf8').on('data', (s: string) => {
      out = (out + s).slice(-2000000)
      opts.onData?.(s)
    })
    child.stderr.setEncoding('utf8').on('data', (s: string) => {
      log = (log + s).slice(-120000)
      opts.onData?.(s)
    })
    child.once('error', (e) => reject(Error((opts.label || '処理') + 'を開始できません。' + e.message)))
    child.once('close', (code) => {
      job.signal.removeEventListener('abort', abort)
      if (job.signal.aborted) return reject(job.signal.reason)
      if (code === 0) return resolve({ out, log })
      const detail = log.includes('No space left')
        ? 'ディスクに空き容量がありません。'
        : log.trim().slice(-420)
      reject(Error((opts.label || '処理') + 'に失敗しました。\n' + detail))
    })
  })
}
function freePort() {
  return new Promise<number>((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const a = s.address() as { port: number }
      s.close(() => resolve(a.port))
    })
  })
}
// Instructions alone rarely change the tone of this model. Worked examples do.
const examples = [
  ['I have never been there before.', 'そこには一度も行ったことがありません。'],
  ["Let's take a look at the results.", '結果を見てみましょう。'],
  ["It doesn't work the way you expect.", '思ったとおりには動きません。'],
]
export function makePrompt(cues: Cue[], i: number, polite = false, terms: Term[] = []) {
  const clean = (s: string) => s.replace(/<\|/g, '＜|').replace(/\s+/g, ' ').trim()
  const source = clean(cues[i].en)
  const sys =
    'あなたは英語の動画字幕を自然な日本語に訳すプロの翻訳者です。英語の原文の意味、否定、話者の立場、数字、固有名詞を正確に保ち、日本語の訳文のみを出力してください。説明や補足は不要です。' +
    (polite ? '文末は「です・ます」調で統一してください。' : '') +
    (terms.length
      ? '\n次の用語が原文にある場合は、指定の訳語を使ってください。\n' +
        terms.map((t) => clean(t.en) + ' → ' + clean(t.ja)).join('\n')
      : '')
  return [
    { role: 'system', content: sys },
    ...(polite
      ? examples.flatMap(([en, ja]) => [
          { role: 'user', content: en },
          { role: 'assistant', content: ja },
        ])
      : []),
    { role: 'user', content: source },
  ]
}
export async function withTranslator<T>(
  t: Tools,
  job: Job,
  prefs: Prefs,
  fn: (translate: (cues: Cue[], index: number) => Promise<string>) => Promise<T>,
) {
  const find = finder(prefs.terms)
  const file = await model(t, 'qwen', job)
  job.signal.throwIfAborted()
  job.progress({ stage: '翻訳を準備中', detail: 'このMacで翻訳モデルを起動しています', fraction: 0 })
  const port = await freePort(),
    token = randomBytes(32).toString('hex')
  const url = `http://127.0.0.1:${port}`
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  const child = spawn(
    t.llama,
    [
      '-m',
      file,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--parallel',
      '1',
      '--ctx-size',
      '2048',
      '--no-webui',
      '--no-warmup',
      '--threads',
      '4',
    ],
    {
      env: { ...process.env, LLAMA_API_KEY: token },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  )
  let log = '',
    exited = false
  child.stderr.setEncoding('utf8').on('data', (s: string) => {
    log = (log + s).slice(-1200)
  })
  child.once('error', (e) => {
    log = e.message
    exited = true
  })
  const done = new Promise<void>((res) =>
    child.once('close', () => {
      exited = true
      res()
    }),
  )
  const abort = () => stop(child)
  job.signal.addEventListener('abort', abort, { once: true })
  try {
    for (let n = 0; ; n++) {
      job.signal.throwIfAborted()
      if (exited || n >= 450)
        throw Error(
          '翻訳の準備ができませんでした。ほかのアプリを閉じて再開してください。\n' + log.slice(-300),
        )
      try {
        const r = await fetch(url + '/v1/models', {
          headers,
          signal: AbortSignal.any([job.signal, AbortSignal.timeout(1500)]),
        })
        const data = (await r.json()) as any
        if (r.ok && data.data?.length) break
      } catch {}
      await delay(250, undefined, { signal: job.signal })
    }
    return await fn(async (cues, i) => {
      const messages = makePrompt(cues, i, prefs.polite, find(cues[i].en))
      const r = await fetch(url + '/v1/chat/completions', {
        method: 'POST',
        headers,
        signal: AbortSignal.any([job.signal, AbortSignal.timeout(120000)]),
        body: JSON.stringify({
          model: 'local',
          messages,
          chat_template_kwargs: { enable_thinking: false },
          temperature: 0,
          max_tokens: 180,
          repeat_penalty: 1.06,
          stream: false,
        }),
      })
      if (!r.ok)
        throw Error(
          '字幕 ' + (i + 1) + ' の翻訳に失敗しました。英文を短くして再試行してください。(' + r.status + ')',
        )
      const { choices } = (await r.json()) as any
      const str = String(choices?.[0]?.message?.content || '')
        .replace(/<think>[\s\S]*?<\/think>/g, '')
        .replace(/^[-・]\s+|^(?:訳文|日本語訳|Translation|TARGET)[:：]\s*/i, '')
        .trim()
      if (!str || choices[0].finish_reason === 'length') return ''
      return str.replace(/\s*\n\s*/g, ' ').trim()
    })
  } finally {
    job.signal.removeEventListener('abort', abort)
    stop(child)
    await done
  }
}
