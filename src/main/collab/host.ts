// The owner's side of collaboration: a WebSocket server (and optionally a link
// to a relay server), invite checks, access enforcement, the master switch,
// and file transfer. Live text editing is handled by the renderer (Yjs); this
// module forwards those messages after checking the sender's access.

import { shell, type WebContents } from 'electron'
import { existsSync, mkdirSync, promises as fsp, readdirSync, statSync } from 'fs'
import { networkInterfaces, userInfo } from 'os'
import { basename, dirname, join, relative, resolve, sep } from 'path'
import WebSocket, { WebSocketServer } from 'ws'
import { isProtectedPath, UNSHARED, type Access, type HostState, type ManifestEntry, type PersonView } from '@shared/collab'
import { encodeInvite } from '@shared/collab'
import { addFsListener } from '../files'
import { log } from '../log'
import { loadSettings } from '../settings'
import {
  deriveKeys,
  newNonce,
  parsePlain,
  plain,
  RELAY_CLOSE,
  RELAY_DATA,
  RELAY_OPEN,
  relayFrame,
  SecureChannel,
  wsLink,
  type Link
} from './channel'
import { addInvite, getProject, patchInvite, removeInvite, tokenOf, updateProject, viewOf, type StoredInvite } from './store'

interface Conn {
  id: string
  link: Link
  stage: 'hello' | 'auth' | 'ready'
  nonceG?: Buffer
  nonceH?: Buffer
  inviteId?: string
  chan?: SecureChannel
  name?: string
}

const MAX_PAYLOAD = 256 * 1024 * 1024

let wc: WebContents | null = null
let root: string | null = null
let server: WebSocketServer | null = null
let relay: WebSocket | null = null
let relayTimer: NodeJS.Timeout | null = null
let relayConnected = false
let lastError: string | null = null
const conns = new Map<string, Conn>()
let connSeq = 0
let treeTimer: NodeJS.Timeout | null = null
let offFs: (() => void) | null = null
/** The owner's current main document and engine (sent to collaborators when they join). */
let meta: { rootFile: string | null; engine: string | null } = { rootFile: null, engine: null }

export function setHostMeta(m: { rootFile: string | null; engine: string | null }): void {
  meta = m
}

export function ownerName(): string {
  const s = loadSettings()
  if (s.collabName?.trim()) return s.collabName.trim()
  try {
    return userInfo().username
  } catch {
    return 'Owner'
  }
}

function projectName(): string {
  return root ? basename(root) : ''
}

function lanAddresses(port: number): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue
      out.push(`${a.address}:${port}`)
    }
  }
  return out
}

export function hostState(): HostState {
  const p = root ? getProject(root, false) : null
  const online = new Map<string, number>()
  for (const c of conns.values()) if (c.stage === 'ready' && c.inviteId) online.set(c.inviteId, (online.get(c.inviteId) ?? 0) + 1)
  const people: PersonView[] = []
  if (p) {
    people.push({ id: 'owner', name: ownerName(), role: 'owner', access: 'write', online: true, color: '#7aa2f7' })
    for (const i of p.invites) {
      if (i.status !== 'accepted') continue
      people.push({ id: i.id, name: i.name || i.email, email: i.email, role: 'collaborator', access: i.access, online: online.has(i.id), color: i.color })
    }
  }
  const addresses = p ? [...(p.publicAddress ? [p.publicAddress.includes(':') ? p.publicAddress : `${p.publicAddress}:${p.port}`] : []), ...lanAddresses(p.port)] : []
  return {
    projectRoot: root,
    projectId: p?.projectId ?? null,
    enabled: !!p?.enabled,
    running: !!server || relayConnected,
    port: p?.port ?? 0,
    addresses,
    publicAddress: p?.publicAddress ?? '',
    relayUrl: p?.relayUrl ?? '',
    relayConnected,
    error: lastError,
    invites: p ? p.invites.map(viewOf) : [],
    people
  }
}

function emitState(): void {
  if (wc && !wc.isDestroyed()) wc.send('collab:hostState', hostState())
  // Guests see who is around (names and colours, not e-mail addresses).
  const people = hostState().people.map(({ email: _e, ...rest }) => (void _e, rest))
  broadcast({ t: 'roster', people })
}

function sendTo(c: Conn, msg: unknown): void {
  if (c.stage === 'ready' && c.chan) c.link.send(c.chan.seal(msg))
}

function broadcast(msg: unknown, except?: string): void {
  for (const c of conns.values()) if (c.id !== except) sendTo(c, msg)
}

/** Messages from the renderer (Yjs updates, presence) to one guest or to all. */
export function sendFromRenderer(to: string, msg: unknown, except?: string): void {
  if (to === '*') broadcast(msg, except)
  else {
    const c = conns.get(to)
    if (c) sendTo(c, msg)
  }
}

function inviteOf(c: Conn): StoredInvite | undefined {
  if (!root || !c.inviteId) return undefined
  return getProject(root)!.invites.find((i) => i.id === c.inviteId)
}

// ------------------------------------------------------------ files

function relOf(abs: string): string {
  return relative(root!, abs).split(sep).join('/')
}

/** Absolute path for a guest-supplied relative path, or null if it escapes the project. */
function safeAbs(rel: unknown): string | null {
  if (!root || typeof rel !== 'string' || !rel || rel.includes('\0')) return null
  const abs = resolve(root, rel.replace(/\//g, sep))
  const r = resolve(root)
  if (abs.toLowerCase() !== r.toLowerCase() && !abs.toLowerCase().startsWith(r.toLowerCase() + sep)) return null
  // Never shared, so never reachable: .git/config can hold access tokens.
  return UNSHARED.test(relOf(abs)) ? null : abs
}

export function manifest(): ManifestEntry[] {
  const out: ManifestEntry[] = []
  if (!root) return out
  const walk = (dir: string, depth: number): void => {
    if (depth > 10 || out.length > 8000) return
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    const stems = new Set(names.filter((n) => /\.tex$/i.test(n)).map((n) => n.slice(0, -4).toLowerCase()))
    for (const n of names) {
      const abs = join(dir, n)
      const rel = relOf(abs)
      if (UNSHARED.test(rel)) continue
      // A PDF next to a .tex of the same name is build output: every collaborator compiles their own.
      if (/\.pdf$/i.test(n) && stems.has(n.slice(0, -4).toLowerCase())) continue
      let st
      try {
        st = statSync(abs)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        out.push({ p: rel, dir: true, size: 0, mtime: 0 })
        walk(abs, depth + 1)
      } else out.push({ p: rel, size: st.size, mtime: Math.round(st.mtimeMs) })
    }
  }
  walk(root, 0)
  return out
}

function scheduleTree(): void {
  if (treeTimer) clearTimeout(treeTimer)
  treeTimer = setTimeout(() => broadcast({ t: 'tree', files: manifest() }), 300)
}

async function handleFs(c: Conn, m: Record<string, unknown>): Promise<void> {
  const op = String(m.op)
  const abs = safeAbs(m.p)
  if (!abs || !root) return sendTo(c, { t: 'fsDone', id: m.id, ok: false, message: 'That path is outside the project.' })
  const to = op === 'rename' ? safeAbs(m.to) : null
  if ([abs, to].some((p) => p && isProtectedPath(relOf(p)))) return sendTo(c, { t: 'fsDone', id: m.id, ok: false, message: 'Collaborators cannot change this file.' })
  try {
    if (op === 'create') {
      if (existsSync(abs)) throw new Error(`${basename(abs)} already exists`)
      mkdirSync(dirname(abs), { recursive: true })
      await fsp.writeFile(abs, typeof m.text === 'string' ? m.text : '', 'utf8')
    } else if (op === 'mkdir') mkdirSync(abs, { recursive: true })
    else if (op === 'rename') {
      if (!to) throw new Error('Invalid target path')
      if (existsSync(to)) throw new Error(`${basename(to)} already exists`)
      mkdirSync(dirname(to), { recursive: true })
      await fsp.rename(abs, to)
    } else if (op === 'delete') {
      if (resolve(abs).toLowerCase() === resolve(root).toLowerCase()) throw new Error('Cannot delete the project folder')
      await shell.trashItem(abs)
    } else if (op === 'upload') {
      mkdirSync(dirname(abs), { recursive: true })
      if (existsSync(abs) && !m.replace) throw new Error(`${basename(abs)} already exists`)
      await fsp.writeFile(abs, Buffer.from(String(m.data ?? ''), 'base64'))
    } else throw new Error(`Unknown operation ${op}`)
    sendTo(c, { t: 'fsDone', id: m.id, ok: true })
    scheduleTree()
  } catch (e) {
    sendTo(c, { t: 'fsDone', id: m.id, ok: false, message: (e as Error).message })
  }
}

async function sendFile(c: Conn, rel: unknown): Promise<void> {
  const abs = safeAbs(rel)
  if (!abs) return
  try {
    const st = await fsp.stat(abs)
    if (!st.isFile()) return
    const data = await fsp.readFile(abs)
    sendTo(c, { t: 'file', p: rel, data: data.toString('base64'), size: st.size, mtime: Math.round(st.mtimeMs) })
  } catch {
    sendTo(c, { t: 'file', p: rel, missing: true })
  }
}

// ------------------------------------------------------------ connections

function kickMessage(reason: 'disabled' | 'removed'): string {
  const who = ownerName()
  const proj = projectName()
  return reason === 'disabled'
    ? `${who} turned off collaboration for “${proj}”. You will be able to open it again as soon as they turn it back on — no new invitation is needed.`
    : `${who} removed your access to “${proj}”.`
}

function kick(c: Conn, reason: 'disabled' | 'removed'): void {
  sendTo(c, { t: 'kick', reason, message: kickMessage(reason) })
  setTimeout(() => c.link.close(4003, reason), 300)
}

function attach(link: Link): void {
  const c: Conn = { id: `c${++connSeq}`, link, stage: 'hello' }
  conns.set(c.id, c)
  link.onClose(() => {
    conns.delete(c.id)
    if (c.stage === 'ready') {
      if (wc && !wc.isDestroyed()) wc.send('collab:msg', c.id, c.inviteId, { t: 'left' })
      if (root && c.inviteId) patchInvite(root, c.inviteId, { lastSeen: Date.now() })
      emitState()
    }
  })
  link.onMessage((buf) => {
    try {
      onFrame(c, buf)
    } catch (e) {
      log('warn', 'collab: bad frame', String(e))
      c.link.close(4002, 'protocol error')
    }
  })
}

function onFrame(c: Conn, buf: Buffer): void {
  if (!root) return c.link.close(4001, 'host-closed')
  const proj = getProject(root)!
  if (c.stage === 'hello') {
    const m = parsePlain(buf)
    if (!m || m.t !== 'hello') return c.link.close(4002, 'expected hello')
    const inv = proj.invites.find((i) => i.id === m.invite)
    if (m.project !== proj.projectId || !inv) {
      c.link.send(plain({ t: 'reject', reason: 'invalid', message: 'This invitation is no longer valid. Ask the owner for a new one.' }))
      return c.link.close(4003, 'invalid')
    }
    if (!proj.enabled) {
      c.link.send(plain({ t: 'reject', reason: 'disabled', message: kickMessage('disabled') }))
      return c.link.close(4003, 'disabled')
    }
    c.nonceG = Buffer.from(String(m.nonce), 'base64')
    c.nonceH = newNonce()
    c.inviteId = inv.id
    c.stage = 'auth'
    c.link.send(plain({ t: 'challenge', nonce: c.nonceH.toString('base64') }))
    return
  }
  if (c.stage === 'auth') {
    const inv = inviteOf(c)
    if (!inv) return c.link.close(4003, 'invalid')
    const keys = deriveKeys(tokenOf(inv), c.nonceG!, c.nonceH!)
    const chan = new SecureChannel(keys.h2g, keys.g2h)
    let m: Record<string, unknown>
    try {
      m = chan.open(buf)
    } catch {
      // Wrong token: someone has the invite id but not the secret.
      return c.link.close(4003, 'auth failed')
    }
    if (m.t !== 'auth') return c.link.close(4002, 'expected auth')
    c.chan = chan
    c.stage = 'ready'
    c.name = String(m.name ?? '').slice(0, 60) || inv.email
    patchInvite(root, inv.id, {
      status: 'accepted',
      name: c.name,
      acceptedAt: inv.acceptedAt ?? Date.now(),
      lastSeen: Date.now()
    })
    const settings = loadSettings()
    const projSettings = settings.projects[root] ?? {}
    sendTo(c, {
      t: 'welcome',
      you: { id: inv.id, name: c.name, access: inv.access, color: inv.color },
      connId: c.id,
      project: {
        id: proj.projectId,
        name: projectName(),
        rootRel: meta.rootFile ? relOf(meta.rootFile) : projSettings.rootFile ? relOf(projSettings.rootFile) : null,
        engine: meta.engine ?? projSettings.engine ?? settings.defaultEngine
      },
      owner: { name: ownerName() },
      files: manifest()
    })
    if (wc && !wc.isDestroyed()) wc.send('collab:msg', c.id, inv.id, { t: 'joined', name: c.name, color: inv.color })
    emitState()
    return
  }
  // Ready: encrypted application messages.
  const m = c.chan!.open(buf)
  const inv = inviteOf(c)
  if (!inv) return kick(c, 'removed')
  if (!proj.enabled) return kick(c, 'disabled')
  const canWrite = inv.access === 'write'
  switch (m.t) {
    case 'get':
      void sendFile(c, m.p)
      return
    case 'fs':
      if (!canWrite) return sendTo(c, { t: 'fsDone', id: m.id, ok: false, message: 'You have read-only access.' })
      void handleFs(c, m)
      return
    case 'y':
      if (!canWrite) {
        sendTo(c, { t: 'access', access: 'read' })
        return
      }
      break
    case 'open':
    case 'close':
    case 'presence':
      break
    default:
      return
  }
  if (wc && !wc.isDestroyed()) wc.send('collab:msg', c.id, inv.id, m)
}

// ------------------------------------------------------------ server / relay

function startServer(port: number): Promise<void> {
  return new Promise((res) => {
    const s = new WebSocketServer({ port, host: process.env.KALLOS_COLLAB_BIND || process.env.TEXIDE_COLLAB_BIND || '0.0.0.0', maxPayload: MAX_PAYLOAD, perMessageDeflate: { threshold: 4096 } })
    s.on('listening', () => {
      server = s
      lastError = null
      log('info', 'collab: listening', { port })
      res()
    })
    s.on('error', (e) => {
      lastError = (e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${port} is in use by another program. Choose another port.` : e.message
      log('warn', 'collab: server error', lastError)
      try {
        s.close()
      } catch {
        /* ignore */
      }
      if (server === s) server = null
      res()
      emitState()
    })
    s.on('connection', (ws, req) => attach(wsLink(ws, req.socket.remoteAddress ?? '?')))
  })
}

function connectRelay(): void {
  if (!root) return
  const p = getProject(root)!
  if (!p.enabled || !p.relayUrl) return
  const url = `${p.relayUrl.replace(/\/+$/, '')}/host?room=${encodeURIComponent(p.projectId)}&key=${encodeURIComponent(p.relayKey)}`
  const ws = new WebSocket(url, { maxPayload: MAX_PAYLOAD })
  relay = ws
  const virtual = new Map<number, { msg: (b: Buffer) => void; close: () => void }>()
  ws.on('open', () => {
    relayConnected = true
    emitState()
  })
  ws.on('message', (d: Buffer) => {
    const type = d.readUInt8(0)
    const id = d.readUInt32BE(1)
    if (type === RELAY_OPEN) {
      let onMsg: (b: Buffer) => void = () => undefined
      let onClose: () => void = () => undefined
      virtual.set(id, { msg: (b) => onMsg(b), close: () => onClose() })
      attach({
        remote: `relay#${id}`,
        send: (b) => ws.readyState === ws.OPEN && ws.send(relayFrame(RELAY_DATA, id, b)),
        close: () => {
          if (ws.readyState === ws.OPEN) ws.send(relayFrame(RELAY_CLOSE, id))
          virtual.get(id)?.close()
          virtual.delete(id)
        },
        onMessage: (cb) => (onMsg = cb),
        onClose: (cb) => (onClose = cb)
      })
    } else if (type === RELAY_DATA) virtual.get(id)?.msg(d.subarray(5))
    else if (type === RELAY_CLOSE) {
      virtual.get(id)?.close()
      virtual.delete(id)
    }
  })
  ws.on('close', (code, reason) => {
    relayConnected = false
    for (const v of virtual.values()) v.close()
    virtual.clear()
    if (relay === ws) relay = null
    if (code === 4009) lastError = `Relay: ${reason.toString() || 'this project is already connected from another computer'}`
    emitState()
    if (root && getProject(root)?.enabled && getProject(root)?.relayUrl) relayTimer = setTimeout(connectRelay, 5000)
  })
  ws.on('error', (e) => {
    lastError = `Relay: ${e.message}`
  })
}

async function start(): Promise<void> {
  if (!root) return
  const p = getProject(root)!
  if (!server) await startServer(p.port)
  if (!relay && p.relayUrl) connectRelay()
  offFs ??= addFsListener((r, list) => {
    if (!root || resolve(r).toLowerCase() !== resolve(root).toLowerCase()) return
    if (list.some((f) => !UNSHARED.test(relOf(f)))) scheduleTree()
  })
  emitState()
}

function stop(closeCode: number, reason: string): void {
  for (const c of conns.values()) c.link.close(closeCode, reason)
  conns.clear()
  server?.close()
  server = null
  if (relayTimer) clearTimeout(relayTimer)
  relayTimer = null
  relay?.close()
  relay = null
  relayConnected = false
  offFs?.()
  offFs = null
}

// ------------------------------------------------------------ API for IPC

export async function hostOpen(w: WebContents, projectRoot: string): Promise<HostState> {
  wc = w
  if (root && resolve(root).toLowerCase() !== resolve(projectRoot).toLowerCase()) stop(4001, 'host-closed')
  root = projectRoot
  lastError = null
  const p = getProject(projectRoot, false)
  if (p?.enabled) await start()
  return hostState()
}

export function hostClose(): void {
  stop(4001, 'host-closed')
  root = null
  emitState()
}

export async function setEnabled(enabled: boolean): Promise<HostState> {
  if (!root) return hostState()
  updateProject(root, { enabled })
  if (enabled) await start()
  else {
    // Master switch off: everyone out, invites stay.
    for (const c of [...conns.values()]) if (c.stage === 'ready') kick(c, 'disabled')
    setTimeout(() => {
      stop(4003, 'disabled')
      emitState()
    }, 500)
  }
  emitState()
  return hostState()
}

export function createInvite(email: string, access: Access): { link: string; id: string } {
  const inv = addInvite(root!, email, access)
  emitState()
  return { link: inviteLink(inv.id)!, id: inv.id }
}

export function inviteLink(id: string): string | null {
  if (!root) return null
  const p = getProject(root)!
  const inv = p.invites.find((i) => i.id === id)
  if (!inv) return null
  const st = hostState()
  return encodeInvite({
    v: 1,
    p: p.projectId,
    n: projectName(),
    o: ownerName(),
    i: inv.id,
    k: tokenOf(inv).toString('base64url'),
    a: st.addresses,
    r: p.relayUrl || undefined,
    access: inv.access
  })
}

export function setAccess(id: string, access: Access): void {
  if (!root) return
  patchInvite(root, id, { access })
  for (const c of conns.values()) if (c.inviteId === id) sendTo(c, { t: 'access', access })
  emitState()
}

export function dropInvite(id: string): void {
  if (!root) return
  for (const c of [...conns.values()]) if (c.inviteId === id) kick(c, 'removed')
  setTimeout(() => {
    removeInvite(root!, id)
    emitState()
  }, 350)
}

export async function setNetwork(patch: { port?: number; publicAddress?: string; relayUrl?: string }): Promise<HostState> {
  if (!root) return hostState()
  const p = updateProject(root, {
    ...(patch.port ? { port: Math.max(1024, Math.min(65535, Math.round(patch.port))) } : {}),
    ...(patch.publicAddress !== undefined ? { publicAddress: patch.publicAddress.trim() } : {}),
    ...(patch.relayUrl !== undefined ? { relayUrl: patch.relayUrl.trim().replace(/^http/, 'ws') } : {})
  })
  if (p.enabled) {
    stop(4001, 'host-closed')
    await start()
  }
  emitState()
  return hostState()
}
