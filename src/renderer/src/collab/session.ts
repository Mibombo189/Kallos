// Renderer side of collaboration: shared text documents (Yjs) bound to the
// Monaco models, live cursors of the other people, and the session lifecycle
// for both the owner ("host") and a collaborator ("guest").
//
// The owner's renderer is the hub: it holds the authoritative Y.Doc of every
// file someone has open, writes changes to disk, and relays updates and cursor
// positions between collaborators (the main process does the networking and
// refuses edits from read-only collaborators).

import * as Y from 'yjs'
import type { Access, GuestState, HostState, PersonView } from '@shared/collab'
import { api } from '../api'
import { contentChanged, getEntry, getOpenText, markSaved, onModelClose, onModelOpen } from '../editor/models'
import { monaco } from '../editor/monaco'
import { getState, useStore } from '../store'
import { isInside, join, relative, samePath } from '../util/paths'

type Role = 'host' | 'guest'

export interface Presence {
  /** Connection id ("owner" for the project owner). */
  id: string
  /** Person id (invite id, or "owner"). */
  person: string
  file: string | null
  anchor?: string
  head?: string
  line?: number
  col?: number
  at: number
}

interface SharedDoc {
  rel: string
  /** Fixed when the document is created: the open project may already be another one when it is saved. */
  abs: string
  doc: Y.Doc
  text: Y.Text
  binding: Binding | null
  saveTimer: ReturnType<typeof setTimeout> | null
}

let role: Role | null = null
let myConnId: string | null = null
const docs = new Map<string, SharedDoc>()
const loading = new Map<string, Promise<SharedDoc>>()
const pendingOpen = new Set<string>()

// ------------------------------------------------------------ helpers

function b64(u: Uint8Array): string {
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}

function unb64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
}

function sessionRoot(): string | null {
  return role === 'guest' ? (getState().collabGuest?.mirror ?? null) : getState().projectRoot
}

function relOf(abs: string): string | null {
  const root = sessionRoot()
  if (!root || !isInside(abs, root)) return null
  return relative(root, abs).replace(/\\/g, '/')
}

function absOf(rel: string): string | null {
  const root = sessionRoot()
  return root ? join(root, rel.replace(/\//g, '\\')) : null
}

/** Is this file's buffer live-shared? Shared buffers are never reloaded from disk. */
export function isShared(path: string): boolean {
  const rel = relOf(path)
  return !!rel && !!docs.get(rel)?.binding
}

/** Can the local user edit this file right now? */
export function canEdit(path: string | null): boolean {
  if (role !== 'guest' || !path) return true
  const g = getState().collabGuest
  if (!g || g.phase !== 'connected' || g.me?.access !== 'write') return false
  const rel = relOf(path)
  return !rel || docs.has(rel)
}

function bump(): void {
  useStore.setState({ collabTick: getState().collabTick + 1 })
}

// ------------------------------------------------------------ model <-> Y.Text binding

class Binding {
  readonly undo: Y.UndoManager
  private applying = false
  private readonly sub: monaco.IDisposable

  constructor(
    readonly sd: SharedDoc,
    readonly model: monaco.editor.ITextModel,
    readonly path: string
  ) {
    const t = sd.text.toString()
    if (model.getValue() !== t) {
      this.applying = true
      model.applyEdits([{ range: model.getFullModelRange(), text: t }])
      this.applying = false
      markSaved(path)
    }
    sd.text.observe(this.onY)
    this.sub = model.onDidChangeContent(this.onModel)
    this.undo = new Y.UndoManager(sd.text, { trackedOrigins: new Set([this]), captureTimeout: 600 })
  }

  private onY = (ev: Y.YTextEvent, tr: Y.Transaction): void => {
    if (tr.origin === this) return
    this.applying = true
    try {
      let index = 0
      for (const op of ev.delta) {
        if (op.retain !== undefined) index += op.retain
        else if (op.insert !== undefined) {
          const pos = this.model.getPositionAt(index)
          const text = op.insert as string
          this.model.applyEdits([{ range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column), text }])
          index += text.length
        } else if (op.delete !== undefined) {
          const a = this.model.getPositionAt(index)
          const b = this.model.getPositionAt(index + op.delete)
          this.model.applyEdits([{ range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), text: '' }])
        }
      }
    } finally {
      this.applying = false
    }
    scheduleCursorRender()
  }

  private onModel = (e: monaco.editor.IModelContentChangedEvent): void => {
    if (this.applying) return
    const changes = [...e.changes].sort((a, b) => b.rangeOffset - a.rangeOffset)
    this.sd.doc.transact(() => {
      for (const c of changes) {
        if (c.rangeLength) this.sd.text.delete(c.rangeOffset, c.rangeLength)
        if (c.text) this.sd.text.insert(c.rangeOffset, c.text)
      }
    }, this)
  }

  destroy(): void {
    this.sd.text.unobserve(this.onY)
    this.sub.dispose()
    this.undo.destroy()
  }
}

function bindIfOpen(sd: SharedDoc): void {
  const e = getEntry(sd.abs)
  if (e && !sd.binding) sd.binding = new Binding(sd, e.model, sd.abs)
}

/** Undo/redo through Yjs for shared files (only your own edits). Returns false if not shared. */
export function collabUndo(model: monaco.editor.ITextModel | null, kind: 'undo' | 'redo'): boolean {
  if (!model || !role) return false
  for (const sd of docs.values()) {
    if (sd.binding?.model === model) {
      if (kind === 'undo') sd.binding.undo.undo()
      else sd.binding.undo.redo()
      return true
    }
  }
  return false
}

function dropDoc(rel: string): void {
  const sd = docs.get(rel)
  if (!sd) return
  sd.binding?.destroy()
  if (sd.saveTimer) clearTimeout(sd.saveTimer)
  sd.doc.destroy()
  docs.delete(rel)
  if (role === 'guest') void api.collab.setLive(rel, false)
}

function dropAll(): void {
  for (const rel of [...docs.keys()]) dropDoc(rel)
  loading.clear()
  pendingOpen.clear()
}

/** Write the shared text to disk shortly after it changes (everyone's edits autosave while collaborating). */
function scheduleSave(sd: SharedDoc): void {
  if (sd.saveTimer) clearTimeout(sd.saveTimer)
  sd.saveTimer = setTimeout(() => void saveDoc(sd), 700)
}

async function saveDoc(sd: SharedDoc): Promise<void> {
  if (sd.saveTimer) clearTimeout(sd.saveTimer)
  sd.saveTimer = null
  const text = sd.text.toString()
  await api.fs.write(sd.abs, text)
  const e = getEntry(sd.abs)
  if (e && e.model.getValue() === text) markSaved(sd.abs)
}

/**
 * Write what others typed in files that are not open here and is still waiting for a pause in typing.
 * Those files have no editor buffer, so nothing else saves them before a build or when the session ends.
 */
export async function saveSharedDocs(): Promise<void> {
  await Promise.all([...docs.values()].filter((sd) => sd.saveTimer && !sd.binding).map(saveDoc))
}

// ------------------------------------------------------------ host

async function hostEnsureDoc(rel: string): Promise<SharedDoc> {
  const have = docs.get(rel)
  if (have) return have
  const busy = loading.get(rel)
  if (busy) return busy
  const p = (async () => {
    const abs = absOf(rel)!
    const text = (getOpenText(abs) ?? (await api.fs.read(abs).catch(() => ''))).replace(/\r\n/g, '\n')
    const doc = new Y.Doc()
    const ytext = doc.getText('t')
    ytext.insert(0, text)
    const sd: SharedDoc = { rel, abs, doc, text: ytext, binding: null, saveTimer: null }
    doc.on('update', (u: Uint8Array, origin: unknown) => {
      const except = typeof origin === 'string' && origin.startsWith('c') ? origin : undefined
      void api.collab.hostSend('*', { t: 'y', p: rel, u: b64(u) }, except)
      scheduleSave(sd)
      if (!sd.binding) contentChanged(abs)
      scheduleCursorRender()
    })
    docs.set(rel, sd)
    bindIfOpen(sd)
    return sd
  })()
  loading.set(rel, p)
  try {
    return await p
  } finally {
    loading.delete(rel)
  }
}

async function onHostMessage(from: string, person: string, m: Record<string, unknown>): Promise<void> {
  const st = getState()
  const who = st.collabHost?.people.find((x) => x.id === person)
  switch (m.t) {
    case 'joined':
      st.toast(`${m.name} joined the project.`, 'success')
      sendLocalPresence(true)
      return
    case 'left': {
      const pres = { ...st.presence }
      delete pres[from]
      useStore.setState({ presence: pres })
      if (who) st.toast(`${who.name} left the project.`)
      void api.collab.hostSend('*', { t: 'presence', id: from, person, file: null, gone: true })
      scheduleCursorRender()
      return
    }
    case 'open': {
      const rel = String(m.p)
      const sd = await hostEnsureDoc(rel)
      void api.collab.hostSend(from, { t: 'ysync', p: rel, u: b64(Y.encodeStateAsUpdate(sd.doc)) })
      return
    }
    case 'y': {
      const rel = String(m.p)
      const sd = docs.get(rel) ?? (await hostEnsureDoc(rel))
      Y.applyUpdate(sd.doc, unb64(String(m.u)), from)
      return
    }
    case 'presence': {
      const p: Presence = { id: from, person, file: (m.file as string) ?? null, anchor: m.anchor as string, head: m.head as string, line: m.line as number, col: m.col as number, at: Date.now() }
      useStore.setState({ presence: { ...getState().presence, [from]: p } })
      void api.collab.hostSend('*', { ...m, t: 'presence', id: from, person }, from)
      scheduleCursorRender()
      return
    }
  }
}

function startHost(): void {
  if (role === 'host') return
  role = 'host'
  myConnId = 'owner'
  // Share every file the owner already has open.
  for (const t of getState().tabs) {
    if (t.kind !== 'text') continue
    const rel = relOf(t.path)
    if (rel) void hostEnsureDoc(rel)
  }
  sendLocalPresence(true)
  bump()
}

function stopSession(): void {
  void saveSharedDocs()
  dropAll()
  role = null
  myConnId = null
  useStore.setState({ presence: {}, collab: null })
  scheduleCursorRender()
  bump()
}

export function applyHostState(s: HostState): void {
  const online = s.people.filter((p) => p.role === 'collaborator' && p.online).length
  useStore.setState({ collabHost: s })
  if (s.running && s.projectRoot && samePath(s.projectRoot, getState().projectRoot)) {
    startHost()
    useStore.setState({ collab: { role: 'host', access: 'write', online } })
  } else if (role === 'host') stopSession()
}

// ------------------------------------------------------------ guest

function guestDocFromSync(rel: string, update: Uint8Array): void {
  const abs = absOf(rel)
  if (!abs) return
  dropDoc(rel)
  const doc = new Y.Doc()
  Y.applyUpdate(doc, update, 'remote')
  const sd: SharedDoc = { rel, abs, doc, text: doc.getText('t'), binding: null, saveTimer: null }
  doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') void api.collab.guestSend({ t: 'y', p: rel, u: b64(u) })
    scheduleSave(sd)
    scheduleCursorRender()
  })
  docs.set(rel, sd)
  pendingOpen.delete(rel)
  void api.collab.setLive(rel, true)
  bindIfOpen(sd)
  bump()
}

function guestRequestOpen(rel: string): void {
  if (docs.has(rel) || pendingOpen.has(rel)) return
  pendingOpen.add(rel)
  void api.collab.guestSend({ t: 'open', p: rel })
}

async function onGuestMessage(m: Record<string, unknown>): Promise<void> {
  const st = getState()
  switch (m.t) {
    case 'welcome':
      myConnId = String(m.connId)
      return
    case 'ready': {
      const g = getState().collabGuest
      if (!g?.mirror) return
      if (m.first || !samePath(getState().projectRoot, g.mirror)) {
        const { openSharedFolder } = await import('./open')
        await openSharedFolder(g)
      } else {
        // Reconnected: the owner's documents are new, so sync every open file again.
        dropAll()
        for (const t of getState().tabs) {
          const rel = t.kind === 'text' ? relOf(t.path) : null
          if (rel) guestRequestOpen(rel)
        }
        st.toast(`Reconnected to ${g.ownerName}.`, 'success')
      }
      sendLocalPresence(true)
      return
    }
    case 'ysync':
      guestDocFromSync(String(m.p), unb64(String(m.u)))
      return
    case 'y': {
      const sd = docs.get(String(m.p))
      if (sd) Y.applyUpdate(sd.doc, unb64(String(m.u)), 'remote')
      return
    }
    case 'file': {
      const abs = absOf(String(m.p))
      if (abs) contentChanged(abs)
      return
    }
    case 'presence': {
      const id = String(m.id)
      const pres = { ...getState().presence }
      if (m.gone) delete pres[id]
      else pres[id] = { id, person: String(m.person ?? id), file: (m.file as string) ?? null, anchor: m.anchor as string, head: m.head as string, line: m.line as number, col: m.col as number, at: Date.now() }
      useStore.setState({ presence: pres })
      scheduleCursorRender()
      return
    }
    case 'access': {
      const access = m.access as Access
      useStore.setState({ collab: { role: 'guest', access, online: getState().collab?.online ?? 0 } })
      st.toast(access === 'write' ? 'You can now edit this project.' : 'Your access was changed to read-only.', 'info')
      bump()
      return
    }
    case 'offline':
      bump()
      return
    case 'ended': {
      const reason = String(m.reason)
      const g = getState().collabGuest
      const title = reason === 'disabled' ? 'Collaboration turned off' : reason === 'removed' ? 'Access removed' : 'Shared project closed'
      useStore.setState({ collabNotice: { title, message: String(m.message) } })
      const { closeSharedFolder } = await import('./open')
      await closeSharedFolder(reason === 'disabled' || reason === 'removed')
      void g
      return
    }
  }
}

export function applyGuestState(s: GuestState): void {
  useStore.setState({ collabGuest: s })
  if (s.phase === 'idle' || s.phase === 'ended') {
    if (role === 'guest') stopSession()
    return
  }
  if (role !== 'guest') {
    if (role === 'host') stopSession()
    role = 'guest'
  }
  useStore.setState({ collab: { role: 'guest', access: s.me?.access ?? 'read', online: s.people.filter((p) => p.online).length } })
  bump()
}

// ------------------------------------------------------------ presence & remote cursors

let presTimer: ReturnType<typeof setTimeout> | null = null
let lastSent = ''

/** Send where my cursor is (throttled). */
export function sendLocalPresence(force = false): void {
  if (!role) return
  if (presTimer && !force) return
  presTimer = setTimeout(() => {
    presTimer = null
    const st = getState()
    const path = st.activeTab
    const rel = path ? relOf(path) : null
    const msg: Record<string, unknown> = { t: 'presence', file: rel, line: st.cursor.line, col: st.cursor.column }
    const sd = rel ? docs.get(rel) : undefined
    const ed = (window as unknown as { __texideEditor?: monaco.editor.ICodeEditor }).__texideEditor
    const model = ed?.getModel()
    const sel = ed?.getSelection()
    if (sd && sel && model && sd.binding?.model === model) {
      const anchor = Y.createRelativePositionFromTypeIndex(sd.text, model.getOffsetAt(sel.getSelectionStart()))
      const head = Y.createRelativePositionFromTypeIndex(sd.text, model.getOffsetAt(sel.getPosition()))
      msg.anchor = b64(Y.encodeRelativePosition(anchor))
      msg.head = b64(Y.encodeRelativePosition(head))
    }
    const key = JSON.stringify(msg)
    if (key === lastSent && !force) return
    lastSent = key
    if (role === 'host') void api.collab.hostSend('*', { ...msg, id: 'owner', person: 'owner' })
    else void api.collab.guestSend(msg)
  }, force ? 0 : 80)
}

export function peopleById(): Map<string, PersonView> {
  const st = getState()
  const list = role === 'host' ? (st.collabHost?.people ?? []) : (st.collabGuest?.people ?? [])
  return new Map(list.map((p) => [p.id, p]))
}

let renderQueued = false
let collection: monaco.editor.IEditorDecorationsCollection | null = null
let collectionEditor: monaco.editor.ICodeEditor | null = null

export function scheduleCursorRender(): void {
  if (renderQueued) return
  renderQueued = true
  requestAnimationFrame(() => {
    renderQueued = false
    renderCursors()
  })
}

function cssKey(id: string): string {
  return id.replace(/[^\w-]/g, '_')
}

function updateCursorStyles(entries: { key: string; name: string; color: string }[]): void {
  let el = document.getElementById('collab-cursor-styles') as HTMLStyleElement | null
  if (!el) {
    el = document.createElement('style')
    el.id = 'collab-cursor-styles'
    document.head.appendChild(el)
  }
  el.textContent = entries
    .map(
      (e) =>
        `.rsel-${e.key}{background:${e.color}38;}` +
        `.rcaret-${e.key}::before{background:${e.color};}` +
        `.rcaret-${e.key}::after{content:${JSON.stringify(e.name)};background:${e.color};}`
    )
    .join('\n')
}

function renderCursors(): void {
  const ed = (window as unknown as { __texideEditor?: monaco.editor.ICodeEditor }).__texideEditor
  if (!ed) return
  if (collectionEditor !== ed) {
    collection = ed.createDecorationsCollection()
    collectionEditor = ed
  }
  const model = ed.getModel()
  const st = getState()
  const decos: monaco.editor.IModelDeltaDecoration[] = []
  const styles: { key: string; name: string; color: string }[] = []
  const people = peopleById()
  const path = st.activeTab
  const rel = path ? relOf(path) : null
  const sd = rel ? docs.get(rel) : undefined
  if (role && model && sd && sd.binding?.model === model) {
    for (const p of Object.values(st.presence)) {
      if (p.id === myConnId || p.file !== rel || !p.head) continue
      const person = people.get(p.person)
      const k = cssKey(p.id)
      styles.push({ key: k, name: person?.name ?? 'Someone', color: person?.color ?? '#999' })
      try {
        const h = Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(unb64(p.head)), sd.doc)
        const a = p.anchor ? Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(unb64(p.anchor)), sd.doc) : h
        if (!h || h.type !== sd.text) continue
        const hp = model.getPositionAt(h.index)
        const ap = a && a.type === sd.text ? model.getPositionAt(a.index) : hp
        if (!ap.equals(hp)) {
          const r = monaco.Range.fromPositions(ap, hp)
          decos.push({ range: r, options: { className: `rsel-${k}`, stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges } })
        }
        decos.push({
          range: new monaco.Range(hp.lineNumber, hp.column, hp.lineNumber, hp.column),
          options: {
            beforeContentClassName: `rcaret rcaret-${k}`,
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
            hoverMessage: { value: person?.name ?? 'Collaborator' }
          }
        })
      } catch {
        /* position from an older document version */
      }
    }
  }
  updateCursorStyles(styles)
  collection?.set(decos)
}

// ------------------------------------------------------------ wiring

let wired = false

export function initCollab(): void {
  if (wired) return
  wired = true
  api.collab.onHostState((s) => applyHostState(s))
  api.collab.onGuestState((s) => applyGuestState(s))
  api.collab.onMessage((from, person, m) => {
    if (role === 'guest' || from === 'host') void onGuestMessage(m)
    else void onHostMessage(from, person, m)
  })
  onModelOpen((path) => {
    const rel = relOf(path)
    if (!rel || !role) return
    if (role === 'host') void hostEnsureDoc(rel).then((sd) => bindIfOpen(sd))
    else {
      const sd = docs.get(rel)
      if (sd) bindIfOpen(sd)
      else guestRequestOpen(rel)
    }
  })
  onModelClose((path) => {
    const rel = relOf(path)
    const sd = rel ? docs.get(rel) : undefined
    if (sd?.binding) {
      sd.binding.destroy()
      sd.binding = null
    }
    // A collaborator stops following a file once they close it.
    if (rel && role === 'guest') dropDoc(rel)
  })
  useStore.subscribe((s, prev) => {
    if ((s.rootFile !== prev.rootFile || s.engine !== prev.engine) && s.projectRoot && role !== 'guest') {
      void api.collab.hostMeta({ rootFile: s.rootFile, engine: s.engine })
    }
    if (s.cursor !== prev.cursor || s.activeTab !== prev.activeTab) {
      sendLocalPresence()
      scheduleCursorRender()
    }
  })
}
