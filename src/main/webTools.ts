// Web lookups for the AI assistant: a DuckDuckGo search and a page reader, run in
// a hidden, sandboxed window with an in-memory session (no cookies kept, no
// downloads, no pop-ups). Only public http(s) addresses: localhost and private
// networks are refused for the page and for everything it loads.

import { BrowserWindow, session, type Session } from 'electron'
import { lookup } from 'dns/promises'
import { isIP } from 'net'

const PARTITION = 'kallos-web' // no "persist:" prefix: memory only
const LOAD_TIMEOUT = 20_000
const MAX_TEXT = 20_000

/** True for loopback, private, link-local, CGNAT and unspecified addresses. */
export function isPrivateIp(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, '')
  if (isIP(v) === 4) {
    const [a, b] = v.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  }
  return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v)
}

const verdicts = new Map<string, boolean>()

/** May the assistant's browser load this URL? Public http(s) hosts only. */
export async function allowedUrl(raw: string): Promise<boolean> {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false
  if (isIP(host)) return !isPrivateIp(host)
  const cached = verdicts.get(host)
  if (cached !== undefined) return cached
  const ok = await lookup(host, { all: true })
    .then((addrs) => addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address)))
    .catch(() => false)
  verdicts.set(host, ok)
  return ok
}

let ses: Session | null = null
function webSession(): Session {
  if (ses) return ses
  ses = session.fromPartition(PARTITION)
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  ses.on('will-download', (e) => e.preventDefault())
  // Every request the page makes (redirects, images, scripts) passes the same check.
  ses.webRequest.onBeforeRequest((d, cb) => {
    if (d.url.startsWith('data:') || d.url.startsWith('blob:')) return cb({})
    void allowedUrl(d.url).then((ok) => cb({ cancel: !ok }))
  })
  return ses
}

let win: BrowserWindow | null = null
function browser(): BrowserWindow {
  if (win && !win.isDestroyed()) return win
  win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 1500,
    webPreferences: { session: webSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: false }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.setAudioMuted(true)
  return win
}

// One lookup at a time, each in a fresh hidden window: a page's leftover scripts
// (a bot check that navigates later) must not take over the next lookup's load.
let queue: Promise<unknown> = Promise.resolve()
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job).finally(closeWebWindow)
  queue = run.catch(() => undefined)
  return run
}

async function load(url: string): Promise<BrowserWindow> {
  if (!(await allowedUrl(url))) throw new Error('That address is not allowed (only public http/https pages).')
  const w = browser()
  await Promise.race([
    w.loadURL(url, { userAgent: w.webContents.getUserAgent().replace(/Electron\/\S+\s?/, '').replace(/Kallos\/\S+\s?/, '') }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('The page took too long to load.')), LOAD_TIMEOUT))
  ]).catch((e: Error) => {
    // A page that keeps loading sub-resources still has usable text.
    if (!/too long/.test(e.message) && !/ERR_ABORTED/.test(e.message)) throw e
  })
  return w
}

export interface SearchHit {
  title: string
  url: string
  snippet: string
}

export function webSearch(query: string): Promise<SearchHit[]> {
  return serial(async () => {
    const w = await load(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query.slice(0, 300))}`)
    const hits = (await w.webContents.executeJavaScript(
      `[...document.querySelectorAll('.result')].slice(0, 8).map(r => {
        const a = r.querySelector('.result__a')
        return { title: a ? a.innerText : '', url: a ? a.href : '', snippet: (r.querySelector('.result__snippet') || {}).innerText || '' }
      })`
    )) as SearchHit[]
    // Result links go through a DuckDuckGo redirect; keep the real address.
    return hits
      .map((h) => {
        try {
          const real = new URL(h.url).searchParams.get('uddg')
          return { ...h, url: real ?? h.url }
        } catch {
          return h
        }
      })
      .filter((h) => h.url.startsWith('http') && !/duckduckgo\.com\/y\.js/.test(h.url))
  })
}

export function fetchPage(url: string, screenshot: boolean, maxDim: number): Promise<{ title: string; url: string; text: string; png?: string }> {
  return serial(async () => {
    const w = await load(url)
    const r = (await w.webContents.executeJavaScript(
      `({ title: document.title, url: location.href, text: (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n') })`
    )) as { title: string; url: string; text: string }
    const text = r.text.length > MAX_TEXT ? r.text.slice(0, MAX_TEXT) + `\n… [truncated ${r.text.length - MAX_TEXT} characters]` : r.text
    let png: string | undefined
    if (screenshot) {
      const img = await w.webContents.capturePage()
      const { width, height } = img.getSize()
      const scale = Math.min(1, maxDim / Math.max(width, height))
      png = (scale < 1 ? img.resize({ width: Math.round(width * scale), height: Math.round(height * scale) }) : img).toPNG().toString('base64')
    }
    return { ...r, text, png }
  })
}

export function closeWebWindow(): void {
  if (win && !win.isDestroyed()) win.destroy()
  win = null
}
