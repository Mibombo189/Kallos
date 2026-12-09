// Registry of open text models (one per file) with dirty tracking.

import { api } from '../api'
import { getState, useStore } from '../store'
import { key } from '../util/paths'
import { indexText, isIndexable } from './projectIndex'
import { monaco } from './monaco'

interface Entry {
  path: string
  model: monaco.editor.ITextModel
  savedAltVersion: number
  viewState: monaco.editor.ICodeEditorViewState | null
}

const entries = new Map<string, Entry>()

type ModelHook = (path: string, model: monaco.editor.ITextModel) => void
const openHooks = new Set<ModelHook>()
const closeHooks = new Set<ModelHook>()

/** Called after a text model is created (collaboration binds it to the shared document). */
export function onModelOpen(h: ModelHook): () => void {
  openHooks.add(h)
  return () => openHooks.delete(h)
}

export function onModelClose(h: ModelHook): () => void {
  closeHooks.add(h)
  return () => closeHooks.delete(h)
}

/** Treat the current content as saved (used when collaboration writes the file). */
export function markSaved(path: string): void {
  const e = entries.get(key(path))
  if (!e) return
  e.savedAltVersion = e.model.getAlternativeVersionId()
  updateDirty(path)
}
let indexTimer: ReturnType<typeof setTimeout> | null = null
type Listener = (path: string) => void
const contentListeners = new Set<Listener>()

export function onContentChange(l: Listener): () => void {
  contentListeners.add(l)
  return () => contentListeners.delete(l)
}

/** Someone else changed a file that is not open here (open files report their own changes). */
export function contentChanged(path: string): void {
  contentListeners.forEach((l) => l(path))
}

function updateDirty(path: string): void {
  const e = entries.get(key(path))
  if (!e) return
  const dirty = e.model.getAlternativeVersionId() !== e.savedAltVersion
  const tabs = getState().tabs
  const t = tabs.find((x) => key(x.path) === key(path))
  if (t && t.dirty !== dirty) {
    useStore.setState({ tabs: tabs.map((x) => (x === t ? { ...x, dirty } : x)) })
  }
}

export function getEntry(path: string): Entry | undefined {
  return entries.get(key(path))
}

export function getOpenText(path: string): string | undefined {
  return entries.get(key(path))?.model.getValue()
}

export async function ensureModel(path: string): Promise<monaco.editor.ITextModel> {
  const existing = entries.get(key(path))
  if (existing) return existing.model
  const text = await api.fs.read(path)
  // Another caller may have created it while we awaited.
  const again = entries.get(key(path))
  if (again) return again.model
  const uri = monaco.Uri.file(path)
  const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, undefined, uri)
  model.setEOL(monaco.editor.EndOfLineSequence.LF)
  const e: Entry = { path, model, savedAltVersion: model.getAlternativeVersionId(), viewState: null }
  entries.set(key(path), e)
  model.onDidChangeContent(() => {
    updateDirty(path)
    contentChanged(path)
    if (isIndexable(path)) {
      if (indexTimer) clearTimeout(indexTimer)
      indexTimer = setTimeout(() => {
        indexText(path, model.getValue())
        useStore.setState({ outlineVersion: getState().outlineVersion + 1 })
      }, 400)
    }
  })
  openHooks.forEach((h) => h(path, model))
  return model
}

export function isDirty(path: string): boolean {
  const e = entries.get(key(path))
  return !!e && e.model.getAlternativeVersionId() !== e.savedAltVersion
}

export async function saveFile(path: string): Promise<void> {
  const e = entries.get(key(path))
  if (!e) return
  await api.fs.write(path, e.model.getValue())
  e.savedAltVersion = e.model.getAlternativeVersionId()
  updateDirty(path)
}

export async function saveAll(): Promise<void> {
  for (const e of entries.values()) {
    if (e.model.getAlternativeVersionId() !== e.savedAltVersion) await saveFile(e.path)
  }
}

export function closeModel(path: string): void {
  const e = entries.get(key(path))
  if (!e) return
  closeHooks.forEach((h) => h(path, e.model))
  e.model.dispose()
  entries.delete(key(path))
}

export function closeAll(): void {
  for (const e of entries.values()) {
    closeHooks.forEach((h) => h(e.path, e.model))
    e.model.dispose()
  }
  entries.clear()
}

/** Reload from disk unless the user has unsaved edits. Returns true if reloaded. */
export async function reloadIfClean(path: string): Promise<boolean> {
  const e = entries.get(key(path))
  if (!e || isDirty(path)) return false
  let text: string
  try {
    text = await api.fs.read(path)
  } catch {
    return false
  }
  if (text.replace(/\r\n/g, '\n') === e.model.getValue()) return false
  e.model.pushEditOperations([], [{ range: e.model.getFullModelRange(), text }], () => null)
  e.savedAltVersion = e.model.getAlternativeVersionId()
  updateDirty(path)
  return true
}

/**
 * Replace a file's content (used by the AI agent). Goes through the model's
 * undo stack when the file is open, then saves to disk.
 */
export async function replaceContent(path: string, text: string): Promise<void> {
  const e = entries.get(key(path))
  if (e) {
    e.model.pushStackElement()
    e.model.pushEditOperations([], [{ range: e.model.getFullModelRange(), text }], () => null)
    e.model.pushStackElement()
    await saveFile(path)
  } else {
    await api.fs.write(path, text)
  }
  if (isIndexable(path)) indexText(path, text)
}

export function setViewState(path: string, vs: monaco.editor.ICodeEditorViewState | null): void {
  const e = entries.get(key(path))
  if (e) e.viewState = vs
}

export function allEntries(): Entry[] {
  return [...entries.values()]
}
