// The collaborator's side: connect with an invite, keep a local mirror of the
// shared project (so the collaborator can compile it), reconnect when the owner
// comes back, and leave when kicked.

import { app, safeStorage, type WebContents } from 'electron'
import { existsSync, mkdirSync, promises as fsp, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, join, relative, resolve, sep } from 'path'
import WebSocket from 'ws'
import { isProtectedPath, UNSHARED, type GuestState, type InvitePayload, type ManifestEntry } from '@shared/collab'
import { log } from '../log'
import { deriveKeys, newNonce, parsePlain, plain, SecureChannel } from './channel'

const MAX_PAYLOAD = 256 * 1024 * 1024

let wc: WebContents | null = null
let invite: InvitePayload | null = null
let myName = ''
let ws: WebSocket | null = null
let chan: SecureChannel | null = null
let retry: NodeJS.Timeout | null = null
let ended = false
let fsSeq = 0
const fsWaiters = new Map<number, (r: { ok: boolean; message?: string }) => void>()
/** What we downloaded: relative path -> size/mtime as reported by the owner. */
let meta = new Map<string, { size: number; mtime: number }>()
/** Files edited live through Yjs: never overwritten by downloads. */
const live = new Set<string>()
let pendingGets = 0
let syncedOnce = false

const state: GuestState = {
  phase: 'idle',
  projectId: null,
  projectName: null,
  ownerName: null,
  mirror: null,
  rootRel: null,
  engine: null,
  me: null,
  people: [],
  message: null
}

function emit(): void {
  if (wc && !wc.isDestroyed()) wc.send('collab:guestState', { ...state })
}

function toRenderer(msg: unknown): void {
  if (wc && !wc.isDestroyed()) wc.send('collab:msg', 'host', 'owner', msg)
}

function safeName(s: string): string {
  return s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 80) || 'Shared project'
}

export function sharedRoot(): string {
  return join(app.getPath('userData'), 'shared')
}

function mirrorAbs(rel: string): string | null {
  if (!state.mirror) return null
  const abs = resolve(state.mirror, rel.replace(/\//g, sep))
  const m = resolve(state.mirror)
  return abs.toLowerCase().startsWith(m.toLowerCase() + sep) ? abs : null
}

/**
 * May the owner put this project path into our local copy? Protected paths may not: latexmk runs a
 * latexmkrc as Perl on every build, so a malicious owner could otherwise run code on a collaborator's
 * computer the moment they open the shared project (it compiles on its own). The owner cannot edit
 * these files on a collaborator anyway — the host blocks the reverse direction with the same check.
 */
export function acceptsFromOwner(rel: string): boolean {
  return !isProtectedPath(rel)
}

function send(msg: unknown): void {
  if (ws && chan && ws.readyState === ws.OPEN) ws.send(chan.seal(msg), { binary: true })
}

export function guestState(): GuestState {
  return { ...state }
}

/** Send a message from the renderer (open/close/y/presence) to the owner. */
export function sendToHost(msg: unknown): void {
  send(msg)
}

export function setLive(rel: string, on: boolean): void {
  if (on) live.add(rel)
  else live.delete(rel)
}

// ------------------------------------------------------------ mirror

function listMirror(dir: string, out: string[] = []): string[] {
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return out
  }
  for (const n of names) {
    const abs = join(dir, n)
    out.push(abs)
    try {
      if (statSync(abs).isDirectory()) listMirror(abs, out)
    } catch {
      /* gone */
    }
  }
  return out
}

async function syncManifest(files: ManifestEntry[]): Promise<void> {
  if (!state.mirror) return
  mkdirSync(state.mirror, { recursive: true })
  const wanted = new Map(files.map((f) => [f.p, f]))
  // Remove what the owner deleted (keep our own build output).
  for (const abs of listMirror(state.mirror).reverse()) {
    const rel = relative(state.mirror, abs).split(sep).join('/')
    if (UNSHARED.test(rel)) continue
    // Keep wanted files, but a protected path (e.g. latexmkrc) must never survive in the copy, even if
    // the owner lists it — an older version, or one slipped in before this check, is deleted here.
    if (wanted.has(rel) && acceptsFromOwner(rel)) continue
    if (/\.pdf$/i.test(rel) && existsSync(abs.replace(/\.pdf$/i, '.tex'))) continue
    try {
      const st = statSync(abs)
      if (st.isDirectory()) {
        if (!readdirSync(abs).length) await fsp.rmdir(abs)
      } else if (meta.has(rel) || !acceptsFromOwner(rel)) {
        await fsp.rm(abs, { force: true })
        meta.delete(rel)
      }
    } catch {
      /* in use */
    }
  }
  for (const f of files) {
    if (!acceptsFromOwner(f.p)) continue
    const abs = mirrorAbs(f.p)
    if (!abs) continue
    if (f.dir) {
      mkdirSync(abs, { recursive: true })
      continue
    }
    if (live.has(f.p)) continue
    const have = meta.get(f.p)
    if (have && have.size === f.size && have.mtime === f.mtime && existsSync(abs)) continue
    pendingGets++
    send({ t: 'get', p: f.p })
  }
  checkSynced()
}

function checkSynced(): void {
  if (pendingGets > 0 || state.phase !== 'syncing') return
  state.phase = 'connected'
  emit()
  toRenderer({ t: 'ready', first: !syncedOnce })
  syncedOnce = true
}

async function writeFile(m: Record<string, unknown>): Promise<void> {
  const rel = String(m.p)
  // The owner must not drop a latexmkrc (or other protected file) into our copy, even unasked: never
  // requested, so no pending "get" to settle here. See acceptsFromOwner.
  if (!acceptsFromOwner(rel)) return
  const abs = mirrorAbs(rel)
  try {
    if (!abs || m.missing || live.has(rel)) return
    mkdirSync(dirname(abs), { recursive: true })
    await fsp.writeFile(abs, Buffer.from(String(m.data ?? ''), 'base64'))
    const mt = Number(m.mtime) / 1000
    await fsp.utimes(abs, mt, mt).catch(() => undefined)
    meta.set(rel, { size: Number(m.size), mtime: Number(m.mtime) })
    // After the first download this is someone's edit in a file that is not open here: the PDF is out of date.
    if (syncedOnce) toRenderer({ t: 'file', p: rel })
  } catch (e) {
    log('warn', 'collab: mirror write failed', { rel, e: String(e) })
  } finally {
    pendingGets = Math.max(0, pendingGets - 1)
    checkSynced()
  }
}

// ------------------------------------------------------------ connection

function candidates(inv: InvitePayload): string[] {
  const urls = inv.a.map((a) => `ws://${a}`)
  if (inv.r) urls.push(`${inv.r.replace(/\/+$/, '')}/join?room=${encodeURIComponent(inv.p)}`)
  return urls
}

/** Open every candidate address at once and keep the first that connects. */
function race(urls: string[]): Promise<WebSocket | null> {
  return new Promise((res) => {
    let left = urls.length
    let won = false
    if (!left) return res(null)
    const sockets = urls.map((u) => {
      const s = new WebSocket(u, { maxPayload: MAX_PAYLOAD, handshakeTimeout: 6000 })
      s.once('open', () => {
        if (won) return s.close()
        won = true
        for (const o of sockets) if (o !== s) o.terminate()
        res(s)
      })
      s.once('error', () => {
        if (--left === 0 && !won) res(null)
      })
      return s
    })
  })
}

async function connect(): Promise<void> {
  if (!invite || ended) return
  state.phase = syncedOnce ? 'waiting' : 'connecting'
  emit()
  const s = await race(candidates(invite))
  if (ended) return s?.close()
  if (!s) {
    state.message = syncedOnce
      ? `Waiting for ${invite.o} to open “${invite.n}”…`
      : `Could not reach ${invite.o}'s computer. They need Kallos open with “${invite.n}” and collaboration turned on.`
    state.phase = syncedOnce ? 'waiting' : 'waiting'
    emit()
    retry = setTimeout(() => void connect(), 5000)
    return
  }
  ws = s
  chan = null
  const nonceG = newNonce()
  s.send(plain({ t: 'hello', v: 1, project: invite.p, invite: invite.i, nonce: nonceG.toString('base64') }), { binary: true })
  s.on('message', (d: Buffer) => {
    try {
      onFrame(d, nonceG)
    } catch (e) {
      log('warn', 'collab guest: bad frame', String(e))
      s.close()
    }
  })
  s.on('close', (code, reason) => {
    if (ws === s) {
      ws = null
      chan = null
    }
    if (ended) return
    const why = reason.toString()
    if (code === 4003 && (why === 'invalid' || why === 'auth failed')) {
      end(why === 'invalid' ? state.message ?? 'This invitation is no longer valid.' : 'The invitation could not be verified.')
      return
    }
    state.phase = 'waiting'
    state.message = code === 4001 ? `${invite?.o} closed “${invite?.n}”. You will reconnect when they open it again.` : `Connection to ${invite?.o} lost. Reconnecting…`
    emit()
    toRenderer({ t: 'offline' })
    retry = setTimeout(() => void connect(), 4000)
  })
}

function end(message: string, reason = 'ended'): void {
  ended = true
  state.phase = 'ended'
  state.message = message
  emit()
  toRenderer({ t: 'ended', reason, message })
  try {
    ws?.close()
  } catch {
    /* ignore */
  }
}

function onFrame(d: Buffer, nonceG: Buffer): void {
  if (!chan) {
    const m = parsePlain(d)
    if (!m) return
    if (m.t === 'reject') {
      end(String(m.message ?? 'The owner rejected the connection.'), String(m.reason))
      if (m.reason === 'invalid' && invite) forgetJoined(invite.p)
      return
    }
    if (m.t === 'challenge') {
      const keys = deriveKeys(Buffer.from(invite!.k, 'base64url'), nonceG, Buffer.from(String(m.nonce), 'base64'))
      chan = new SecureChannel(keys.g2h, keys.h2g)
      ws!.send(chan.seal({ t: 'auth', name: myName }), { binary: true })
    }
    return
  }
  const m = chan.open(d)
  switch (m.t) {
    case 'welcome': {
      const you = m.you as GuestState['me']
      const project = m.project as { id: string; name: string; rootRel: string | null; engine: string }
      state.me = you
      state.projectId = project.id
      state.projectName = project.name
      state.ownerName = (m.owner as { name: string }).name
      state.rootRel = project.rootRel
      state.engine = project.engine
      state.mirror = join(sharedRoot(), safeName(project.id), safeName(project.name))
      state.message = null
      state.phase = 'syncing'
      emit()
      rememberJoin(invite!)
      toRenderer({ t: 'welcome', connId: m.connId })
      void syncManifest(m.files as ManifestEntry[])
      return
    }
    case 'tree':
      void syncManifest(m.files as ManifestEntry[])
      return
    case 'file':
      void writeFile(m)
      return
    case 'roster':
      state.people = m.people as GuestState['people']
      emit()
      return
    case 'access':
      if (state.me) state.me = { ...state.me, access: m.access as 'read' | 'write' }
      emit()
      toRenderer(m)
      return
    case 'kick':
      end(String(m.message), String(m.reason))
      if (m.reason === 'removed' && invite) forgetJoined(invite.p)
      return
    case 'fsDone': {
      const w = fsWaiters.get(Number(m.id))
      fsWaiters.delete(Number(m.id))
      w?.({ ok: !!m.ok, message: m.message as string | undefined })
      return
    }
    default:
      toRenderer(m)
  }
}

// ------------------------------------------------------------ API for IPC

export async function joinSession(w: WebContents, inv: InvitePayload, name: string): Promise<GuestState> {
  leave(false)
  wc = w
  invite = inv
  myName = name.trim().slice(0, 60) || 'Guest'
  ended = false
  syncedOnce = false
  meta = new Map()
  live.clear()
  pendingGets = 0
  Object.assign(state, { phase: 'connecting', projectId: inv.p, projectName: inv.n, ownerName: inv.o, mirror: null, rootRel: null, engine: null, me: null, people: [], message: null })
  emit()
  void connect()
  return guestState()
}

/** Leave the session. `purge` deletes the local copy (used after being removed). */
export function leave(purge: boolean): void {
  ended = true
  if (retry) clearTimeout(retry)
  retry = null
  try {
    ws?.close(1000, 'left')
  } catch {
    /* ignore */
  }
  ws = null
  chan = null
  const mirror = state.mirror
  if (purge && mirror && resolve(mirror).toLowerCase().startsWith(resolve(sharedRoot()).toLowerCase() + sep)) {
    void fsp.rm(dirname(mirror), { recursive: true, force: true }).catch((e) => log('warn', 'collab: purge failed', String(e)))
  }
  Object.assign(state, { phase: 'idle', projectId: null, mirror: null, me: null, people: [], message: null })
  invite = null
  emit()
}

/** File operations on the shared project (the owner applies them). */
export function guestFs(op: Record<string, unknown>): Promise<{ ok: boolean; message?: string }> {
  return new Promise((res) => {
    if (!chan) return res({ ok: false, message: 'Not connected to the owner.' })
    const id = ++fsSeq
    fsWaiters.set(id, res)
    send({ t: 'fs', ...op, id })
    setTimeout(() => {
      if (fsWaiters.delete(id)) res({ ok: false, message: 'The owner did not answer.' })
    }, 60000)
  })
}

/** Upload local files/folders into the shared project at `destRel`, then (move) recycle the originals. */
export async function guestUpload(sources: string[], destRel: string, move: boolean): Promise<{ imported: number; errors: string[] }> {
  const errors: string[] = []
  let imported = 0
  for (const src of sources) {
    const base = basename(src)
    const files: { abs: string; rel: string }[] = []
    try {
      if (statSync(src).isDirectory()) {
        for (const abs of listMirror(src)) if (statSync(abs).isFile()) files.push({ abs, rel: relative(dirname(src), abs).split(sep).join('/') })
      } else files.push({ abs: src, rel: base })
      let ok = true
      for (const f of files) {
        const data = await fsp.readFile(f.abs)
        const r = await guestFs({ op: 'upload', p: (destRel ? destRel + '/' : '') + f.rel, data: data.toString('base64') })
        if (!r.ok) {
          ok = false
          errors.push(`${f.rel}: ${r.message}`)
        }
      }
      if (ok) {
        imported++
        if (move) await fsp.rm(src, { recursive: true, maxRetries: 3 })
      }
    } catch (e) {
      errors.push(`${base}: ${(e as Error).message}`)
    }
  }
  return { imported, errors }
}

// ------------------------------------------------------------ "Shared with me"

interface Joined {
  projectId: string
  name: string
  owner: string
  access: string
  joinedAt: number
  /** The invite payload, encrypted with safeStorage (it contains the secret token). */
  enc: string
}

const joinedFile = (): string => join(app.getPath('userData'), 'shared-with-me.json')

function readJoined(): Joined[] {
  try {
    return JSON.parse(readFileSync(joinedFile(), 'utf8')) as Joined[]
  } catch {
    return []
  }
}

function writeJoined(list: Joined[]): void {
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(joinedFile(), JSON.stringify(list, null, 2), 'utf8')
}

function rememberJoin(inv: InvitePayload): void {
  if (!safeStorage.isEncryptionAvailable()) return
  const enc = safeStorage.encryptString(JSON.stringify(inv)).toString('base64')
  const list = readJoined().filter((j) => j.projectId !== inv.p)
  list.unshift({ projectId: inv.p, name: inv.n, owner: inv.o, access: state.me?.access ?? inv.access, joinedAt: Date.now(), enc })
  writeJoined(list.slice(0, 30))
}

export function listJoined(): { projectId: string; name: string; owner: string; access: string; joinedAt: number }[] {
  return readJoined().map(({ enc: _e, ...rest }) => (void _e, rest))
}

export function joinedInvite(projectId: string): InvitePayload | null {
  const j = readJoined().find((x) => x.projectId === projectId)
  if (!j) return null
  try {
    return JSON.parse(safeStorage.decryptString(Buffer.from(j.enc, 'base64'))) as InvitePayload
  } catch {
    return null
  }
}

export function forgetJoined(projectId: string): void {
  writeJoined(readJoined().filter((j) => j.projectId !== projectId))
}
