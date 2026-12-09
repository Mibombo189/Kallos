// Bringing files and folders into the project: Import… menu items, drag and
// drop from File Explorer, and drag-moves inside the file tree.

import { api } from './api'
import { closeModel, getEntry, isDirty, saveFile } from './editor/models'
import { openFile, openFolder, refreshTree } from './project'
import { getState, useStore } from './store'
import { basename, dirname, extname, isInside, samePath } from './util/paths'
import { sharedDest } from './collab/fsops'

export type ImportMode = 'move' | 'copy'

function underOrSame(p: string, base: string): boolean {
  return samePath(p, base) || isInside(p, base)
}

/** Tabs whose file moved: point them at the new location. */
async function retargetTabs(from: string, to: string): Promise<void> {
  const st = getState()
  let changed = false
  const tabs = []
  for (const t of st.tabs) {
    if (!underOrSame(t.path, from)) {
      tabs.push(t)
      continue
    }
    const next = to + t.path.slice(from.length)
    if (t.kind === 'text' && getEntry(t.path)) closeModel(t.path)
    tabs.push({ ...t, path: next, dirty: false })
    changed = true
  }
  if (!changed) return
  const active = st.activeTab && underOrSame(st.activeTab, from) ? to + st.activeTab.slice(from.length) : st.activeTab
  useStore.setState({ tabs, activeTab: null })
  if (active) await openFile(active)
  let root = getState().rootFile
  if (root && underOrSame(root, from)) {
    root = to + root.slice(from.length)
    useStore.setState({ rootFile: root })
  }
}

/**
 * Move (default) or copy `sources` into `destDir` (the project root when omitted).
 * With no project open, a dropped folder is opened as the project instead.
 */
export async function importInto(sources: string[], destDir?: string, mode: ImportMode = 'move'): Promise<void> {
  const st = getState()
  sources = sources.filter(Boolean)
  if (!sources.length) return
  if (!st.projectRoot) {
    const stat = await api.fs.stat(sources[0])
    if (stat.isDir) await openFolder(sources[0])
    else {
      await openFolder(dirname(sources[0]))
      await openFile(sources[0])
    }
    return
  }
  const dest = destDir ?? st.projectRoot
  const shared = sharedDest(dest)
  if (shared !== null) {
    // A project someone shared with you: upload to the owner.
    if (st.collabGuest?.me?.access !== 'write') {
      st.toast('You have read-only access to this shared project.', 'error')
      return
    }
    st.toast(`Sending ${sources.length} item(s) to ${st.collabGuest?.ownerName}…`)
    const r = await api.collab.guestUpload(sources, shared, mode === 'move')
    if (r.errors.length) st.toast(`Problems: ${r.errors.join('; ')}`, 'error')
    else st.toast(`${verb(mode)} ${r.imported} item(s) into the shared project.`, 'success')
    return
  }
  // Save open files that are about to move inside the project, so nothing is lost.
  for (const t of st.tabs) {
    if (t.kind === 'text' && isDirty(t.path) && sources.some((s) => underOrSame(t.path, s))) await saveFile(t.path)
  }
  let res
  try {
    res = await api.fs.import(sources, dest, mode)
  } catch (e) {
    st.toast(`Import failed: ${(e as Error).message}`, 'error')
    return
  }
  for (const m of res.imported) {
    if (isInside(m.from, st.projectRoot) && mode === 'move') await retargetTabs(m.from, m.to)
  }
  await refreshTree()
  window.dispatchEvent(new CustomEvent('texide:reveal', { detail: dest }))
  const n = res.imported.length
  if (res.errors.length) st.toast(`${n ? `${verb(mode)} ${n} item(s). ` : ''}Problems: ${res.errors.join('; ')}`, 'error')
  else if (n) {
    const where = samePath(dest, st.projectRoot) ? 'the project' : basename(dest)
    st.toast(n === 1 ? `${verb(mode)} ${basename(res.imported[0].to)} into ${where}.` : `${verb(mode)} ${n} items into ${where}.`, 'success')
    // A single imported text file is handy to open straight away.
    if (n === 1 && /\.(tex|bib|sty|cls|txt|md)$/i.test(extname(res.imported[0].to)) && !isInside(res.imported[0].from, st.projectRoot)) {
      await openFile(res.imported[0].to)
    }
  }
}

function verb(mode: ImportMode): string {
  return mode === 'move' ? 'Moved' : 'Copied'
}

export async function importFilesDialog(destDir?: string): Promise<void> {
  const files = await api.dialog.openFiles('Import files (they are moved into the project)')
  if (files.length) await importInto(files, destDir, 'move')
}

export async function importFoldersDialog(destDir?: string): Promise<void> {
  const dirs = await api.dialog.openFolders('Import folders (they are moved into the project)')
  if (dirs.length) await importInto(dirs, destDir, 'move')
}

let dragging: string[] | null = null

/** True while items dragged from the file tree are in flight. */
export const inAppDrag = (): boolean => dragging !== null

/**
 * Drag tree items as real files (a native drag), so they can leave the window:
 * File Explorer receives a copy, drops inside Kallos move them as before.
 */
export function dragOut(paths: string[]): void {
  dragging = paths
  void api.fs.startDrag(paths).finally(() => (dragging = null))
}

/** Paths of the files carried by a drag (from the tree or from File Explorer). */
export function droppedPaths(dt: DataTransfer): string[] {
  const paths: string[] = []
  for (const f of Array.from(dt.files)) {
    try {
      const p = api.fs.pathForFile(f)
      if (p) paths.push(p)
    } catch {
      /* not a real file (e.g. dragged text) */
    }
  }
  return paths
}

export function isFileDrag(dt: DataTransfer | null): boolean {
  return !!dt && Array.from(dt.types).includes('Files')
}
