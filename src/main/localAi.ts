// The built-in local AI: Qwen3.5 4B (with its vision projector) served by the
// bundled llama.cpp llama-server. The model files are downloaded on request to
// %LOCALAPPDATA%\Kallos\models (never shipped in the installer). The server runs
// only while AI assistance is on with this provider selected, listens on
// 127.0.0.1 at a random port behind a random API key, and stops when idle.

import { app, BrowserWindow, net } from 'electron'
import { execFile, spawn, type ChildProcess } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import { createServer } from 'net'
import { totalmem } from 'os'
import { dirname, join } from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { LOCAL_MODEL_ID, type LocalAiStatus } from '@shared/types'
import { loadSettings } from './settings'
import { portableDataDir, vcRuntimeMissing } from './installation'

const FILES = [
  {
    name: 'Qwen3.5-4B-Q4_K_M.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf',
    approxBytes: 2_741_000_000,
    sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4'
  },
  {
    name: 'mmproj-F16.gguf',
    url: 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/mmproj-F16.gguf',
    approxBytes: 672_000_000,
    sha256: 'cd88edcf8d031894960bb0c9c5b9b7e1fea6ebee02b9f7ce925a00d12891f864'
  }
]
const IDLE_MS = 10 * 60 * 1000

// GPU memory of this model, measured from llama-server's load log (b12974, Vulkan):
// weights, vision projector at worst, fixed buffers, and the KV cache per token
// (only 8 of its 32 layers use attention: 512 MiB at 16k).
const MODEL_MIB = 2604
const MMPROJ_MIB = 890
const FIXED_MIB = 140
const KV_KIB_PER_TOKEN = 32
const MARGIN_MIB = 512

/**
 * Context size for the built-in model. A GPU gets the biggest size that fits
 * fully in its free memory (32k or 16k). CPU-only gets 8k: prompt reading runs
 * at ~130 tokens/s there, so a full 16k prompt would take about 2 minutes.
 */
export function pickLocalCtx(gpuFreeMiB: number | null, override: number): number {
  if (override > 0) return override
  if (gpuFreeMiB === null) return 8192
  const need = (ctx: number): number => MODEL_MIB + MMPROJ_MIB + FIXED_MIB + (ctx * KV_KIB_PER_TOKEN) / 1024 + MARGIN_MIB
  if (gpuFreeMiB >= need(32768)) return 32768
  if (gpuFreeMiB >= need(16384)) return 16384
  return 8192
}

// The portable copy keeps the model in its own data folder, so nothing lands on the PC.
const portable = portableDataDir(process.execPath, app.isPackaged, existsSync)
const modelsDir = (): string => (portable ? join(portable, 'models') : join(process.env.LOCALAPPDATA || app.getPath('userData'), 'Kallos', 'models'))
const filePath = (name: string): string => join(modelsDir(), name)
const serverExe = (): string => join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'), 'llama', 'llama-server.exe')

const installed = (): boolean => FILES.every((f) => existsSync(filePath(f.name)))

const st: Omit<LocalAiStatus, 'installed'> = { downloading: false, received: 0, total: 0, error: null, running: false, starting: false, device: null, ctx: null }

export function localAiStatus(): LocalAiStatus {
  return { ...st, installed: installed() }
}

let lastEmit = 0
function emit(force = false): void {
  const now = Date.now()
  if (!force && now - lastEmit < 250) return
  lastEmit = now
  const s = localAiStatus()
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('localAi:status', s)
}

// ---------------------------------------------------------------- download

let dlCtrl: AbortController | null = null

async function sha256(file: string): Promise<string> {
  const h = createHash('sha256')
  await pipeline(createReadStream(file, { highWaterMark: 1 << 20 }), h)
  return h.digest('hex')
}

/** Download the missing model files, resuming partial ones, and check their SHA-256. */
export async function downloadModel(): Promise<LocalAiStatus> {
  if (dlCtrl) return localAiStatus()
  const ctrl = new AbortController()
  dlCtrl = ctrl
  Object.assign(st, { downloading: true, error: null, received: 0 })
  try {
    mkdirSync(modelsDir(), { recursive: true })
    const sizes = FILES.map((f) => (existsSync(filePath(f.name)) ? statSync(filePath(f.name)).size : f.approxBytes))
    const done = (upTo: number): number => sizes.slice(0, upTo).reduce((a, b) => a + b, 0)
    st.total = done(FILES.length)
    for (let k = 0; k < FILES.length; k++) {
      const f = FILES[k]
      const dest = filePath(f.name)
      if (existsSync(dest)) continue
      const part = dest + '.part'
      const have = existsSync(part) ? statSync(part).size : 0
      const res = await net.fetch(f.url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: ctrl.signal })
      if (res.status !== 200 && res.status !== 206) throw new Error(`The download server answered HTTP ${res.status} for ${f.name}.`)
      const resumed = res.status === 206
      const length = Number(res.headers.get('content-length') ?? 0)
      if (length) sizes[k] = (resumed ? have : 0) + length
      st.total = done(FILES.length)
      let got = resumed ? have : 0
      await pipeline(
        Readable.fromWeb(res.body as never),
        async function* (src: AsyncIterable<Buffer>) {
          for await (const chunk of src) {
            got += chunk.length
            st.received = done(k) + got
            emit()
            yield chunk
          }
        },
        createWriteStream(part, { flags: resumed ? 'a' : 'w' })
      )
      if ((await sha256(part)) !== f.sha256) {
        unlinkSync(part)
        throw new Error(`${f.name} was damaged in transit (checksum mismatch). Download again.`)
      }
      renameSync(part, dest)
    }
    st.received = st.total
  } catch (e) {
    const msg = (e as Error).message
    st.error = ctrl.signal.aborted
      ? null
      : msg.startsWith('net::')
        ? `Could not reach huggingface.co (${msg}). Check the internet connection; a firewall or antivirus may be blocking the site. Partial downloads resume.`
        : msg
  } finally {
    dlCtrl = null
    st.downloading = false
    emit(true)
  }
  return localAiStatus()
}

export function cancelDownload(): void {
  dlCtrl?.abort()
}

/** Remove the model files (and partial downloads) from this computer. */
export async function deleteModel(): Promise<LocalAiStatus> {
  cancelDownload()
  stopServer()
  for (const f of FILES) {
    for (const p of [filePath(f.name), filePath(f.name) + '.part']) {
      try {
        if (existsSync(p)) unlinkSync(p)
      } catch {
        /* in use: reported by the status below */
      }
    }
  }
  st.error = installed() ? 'Some files are still in use; close Kallos and delete the models folder by hand.' : null
  Object.assign(st, { received: 0, total: 0 })
  emit(true)
  return localAiStatus()
}

// ---------------------------------------------------------------- server

let proc: ChildProcess | null = null
let server: { url: string; key: string; ctx: number } | null = null
let starting: Promise<{ url: string; key: string; ctx: number }> | null = null
let idle: ReturnType<typeof setTimeout> | null = null

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => resolve(port))
    })
  })
}

/**
 * The GPU to use: the one with the most free memory, skipping integrated GPUs
 * (their "memory" is shared system RAM, at least ~45% of it, and slower than
 * the CPU path). No suitable GPU: CPU only.
 */
async function pickDevice(exe: string): Promise<{ arg: string; label: string; free: number | null }> {
  const out = await new Promise<string>((resolve) =>
    execFile(exe, ['--list-devices'], { windowsHide: true, timeout: 20000 }, (_e, so, se) => resolve(`${so}\n${se}`))
  )
  const ram = totalmem() / 2 ** 20
  const gpus = [...out.matchAll(/^\s*(\w+\d+): (.+?) \((\d+) MiB, (\d+) MiB free\)/gm)]
    .map((m) => ({ id: m[1], name: m[2], total: Number(m[3]), free: Number(m[4]) }))
    .filter((g) => g.total < ram * 0.45 && g.free >= 1500)
    .sort((a, b) => b.free - a.free)
  return gpus[0] ? { arg: gpus[0].id, label: gpus[0].name, free: gpus[0].free } : { arg: 'none', label: 'CPU', free: null }
}

function touch(): void {
  if (idle) clearTimeout(idle)
  idle = setTimeout(stopServer, IDLE_MS)
}

async function start(): Promise<{ url: string; key: string; ctx: number }> {
  if (!installed()) throw new Error('The built-in model is not downloaded yet. Download it in Settings › AI assistant.')
  const exe = serverExe()
  if (!existsSync(exe)) throw new Error('The built-in AI runtime is missing from this installation.')
  const missing = vcRuntimeMissing([dirname(exe), join(process.env.SystemRoot || 'C:\\Windows', 'System32')], existsSync)
  if (missing.length)
    throw new Error(
      `The built-in AI needs the Microsoft Visual C++ Redistributable (x64), which is not installed (missing ${missing.join(', ')}). ` +
        'Run the Kallos installer again, or install it from https://aka.ms/vs/17/release/vc_redist.x64.exe, then try again.'
    )
  st.starting = true
  emit(true)
  try {
    const [port, dev] = await Promise.all([freePort(), pickDevice(exe)])
    const key = randomBytes(24).toString('hex')
    const ctx = pickLocalCtx(dev.free, loadSettings().aiLocalContext)
    console.log(`[kallos] built-in AI on ${dev.label}${dev.free !== null ? ` (${dev.free} MiB free)` : ''}, context ${ctx} tokens`)
    const args = [
      '-m', filePath(FILES[0].name),
      '--mmproj', filePath(FILES[1].name),
      '--host', '127.0.0.1',
      '--port', String(port),
      '--api-key', key,
      '-c', String(ctx),
      '-np', '1',
      '--jinja',
      '--reasoning-budget', '0',
      '--no-webui',
      '-a', LOCAL_MODEL_ID,
      '-dev', dev.arg
    ]
    const p = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    proc = p
    const log: string[] = []
    const keep = (b: Buffer): void => {
      log.push(...b.toString().split(/\r?\n/).filter(Boolean))
      log.splice(0, Math.max(0, log.length - 40))
    }
    p.stdout?.on('data', keep)
    p.stderr?.on('data', keep)
    p.on('exit', () => {
      if (proc === p) {
        proc = null
        server = null
        Object.assign(st, { running: false, device: null, ctx: null })
        emit(true)
      }
    })
    // Loading takes a few seconds on a GPU, longer from a cold disk or on the CPU.
    const deadline = Date.now() + 180_000
    for (;;) {
      if (p.exitCode !== null) throw new Error(`The built-in AI stopped while loading:\n${log.slice(-8).join('\n')}`)
      if (Date.now() > deadline) {
        p.kill()
        throw new Error('The built-in AI took too long to load.')
      }
      const ok = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok).catch(() => false)
      if (ok) break
      await new Promise((r) => setTimeout(r, 500))
    }
    server = { url: `http://127.0.0.1:${port}/v1`, key, ctx }
    Object.assign(st, { running: true, device: dev.label, error: null, ctx })
    return server
  } finally {
    st.starting = false
    emit(true)
  }
}

/** Start the server if needed and return its address; every call counts as activity. */
export async function ensureServer(): Promise<{ url: string; key: string; ctx: number }> {
  touch()
  if (server && proc && proc.exitCode === null) return server
  starting ??= start().finally(() => {
    starting = null
  })
  return starting
}

export function localServerKey(): string | null {
  return server?.key ?? null
}

export function stopServer(): void {
  if (idle) clearTimeout(idle)
  idle = null
  const p = proc
  proc = null
  server = null
  if (p && p.exitCode === null) p.kill()
  if (st.running) {
    Object.assign(st, { running: false, device: null, ctx: null })
    emit(true)
  }
}
