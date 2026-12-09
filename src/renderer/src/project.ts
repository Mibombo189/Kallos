// High-level IDE actions shared by menus, shortcuts, components and the agent.

import type { CompileResult, EngineId, FileNode, LogIssue, ProjectSettings, Settings } from '@shared/types'
import { ENGINES } from '@shared/types'
import { errorSpot, spotColumns } from '@shared/logParser'
import { api } from './api'
import { indexProject, indexText, isIndexable, listFiles, removeFile } from './editor/projectIndex'
import { buildQueue } from './livePreview'
import { closeAll, closeModel, ensureModel, getEntry, getOpenText, isDirty, reloadIfClean, saveAll, saveFile } from './editor/models'
import { monaco } from './editor/monaco'
import { refreshActivePackages } from './editor/completion'
import { getState, useStore, type SidebarView } from './store'
import { restoreTabs } from './util/tabOps'
import { askText } from './components/Prompt'
import { basename, dirname, extname, isInside, join, key, resolveIn, samePath, stripExt } from './util/paths'
import { tabKindOf } from './util/fileTypes'
import { applyHostState, isShared, saveSharedDocs } from './collab/session'
import { createFile } from './collab/fsops'

// ------------------------------------------------------------ editor bridge

type Reveal = (path: string, line: number, column?: number) => void
let revealImpl: Reveal | null = null
let focusImpl: (() => void) | null = null

export function registerEditorBridge(reveal: Reveal, focus: () => void): void {
  revealImpl = reveal
  focusImpl = focus
}

export function focusEditor(): void {
  focusImpl?.()
}

// ------------------------------------------------------------ settings

export async function updateSettings(patch: Partial<ReturnType<typeof getState>['settings']>): Promise<void> {
  const s = await api.settings.set(patch)
  useStore.setState({ settings: s })
  if (patch.theme) {
    await api.app.setTheme(patch.theme)
    document.documentElement.dataset.theme = patch.theme
    monaco.editor.setTheme(patch.theme === 'dark' ? 'texide-dark' : 'texide-light')
  }
  if (patch.uiScale !== undefined) await api.app.zoom(patch.uiScale)
  if (patch.accentColor !== undefined || patch.theme) applyAccent(s.accentColor)
}

/** Shell escape lets a document run programs, so turning it on asks first. */
export async function setShellEscape(on: boolean): Promise<void> {
  if (
    on &&
    !(await api.dialog.confirm(
      'Allow shell escape?',
      'Documents compiled with -shell-escape can run any program on this computer. Packages such as minted need it. Only turn it on for documents you trust.'
    ))
  )
    return
  await updateSettings({ shellEscape: on })
}

/** Accent colour override (buttons, highlights, active items). */
export function applyAccent(color: string): void {
  const el = document.documentElement.style
  if (!color) {
    for (const v of ['--accent', '--accent-strong', '--accent-soft']) el.removeProperty(v)
    return
  }
  el.setProperty('--accent', color)
  el.setProperty('--accent-strong', `color-mix(in srgb, ${color} 82%, black)`)
  el.setProperty('--accent-soft', `color-mix(in srgb, ${color} 16%, transparent)`)
}

/** Ctrl+= / Ctrl+- / Ctrl+0: change the interface scale. */
export function zoomBy(step: number | null): void {
  const cur = getState().settings.uiScale || 1
  const next = step === null ? 1.15 : Math.round(Math.max(0.7, Math.min(2.5, cur + step)) * 100) / 100
  void updateSettings({ uiScale: next })
  getState().toast(`Interface scale ${Math.round(next * 100)}%`)
}

// ------------------------------------------------------------ folders & files

function findMainCandidates(tree: FileNode): string[] {
  return listFiles(tree, (p) => extname(p) === '.tex')
}

async function detectRoot(tree: FileNode): Promise<string | null> {
  const cands = findMainCandidates(tree)
  const prefer = ['main.tex', 'thesis.tex', 'paper.tex', 'report.tex', 'document.tex']
  const withClass: string[] = []
  for (const c of cands.slice(0, 200)) {
    try {
      const t = getOpenText(c) ?? (await api.fs.read(c))
      if (/^[^%\n]*\\documentclass/m.test(t)) withClass.push(c)
    } catch {
      /* ignore */
    }
  }
  const byDepth = (a: string, b: string): number => a.split(/[\\/]/).length - b.split(/[\\/]/).length
  withClass.sort(byDepth)
  return withClass.find((c) => prefer.includes(basename(c).toLowerCase())) ?? withClass[0] ?? cands.sort(byDepth)[0] ?? null
}

let pruning = false

/**
 * Drop folders that no longer exist (deleted, renamed, moved) from the recent
 * list and the per-project settings. Runs at start-up, when the window gets
 * focus and when the File menu opens.
 */
export async function pruneRecentFolders(): Promise<void> {
  if (pruning) return
  pruning = true
  try {
    const s = getState().settings
    const known = [...new Set([...s.recentFolders, ...Object.keys(s.projects), ...(s.lastFolder ? [s.lastFolder] : [])])]
    const alive = new Map<string, boolean>()
    await Promise.all(known.map(async (f) => alive.set(f, await api.fs.exists(f).catch(() => true))))
    const patch: Partial<Settings> = {}
    const recent = s.recentFolders.filter((f) => alive.get(f))
    if (recent.length !== s.recentFolders.length) patch.recentFolders = recent
    if (s.lastFolder && !alive.get(s.lastFolder)) patch.lastFolder = null
    const gone = Object.keys(s.projects).filter((f) => !alive.get(f))
    if (gone.length) patch.projects = Object.fromEntries(Object.entries(s.projects).filter(([f]) => alive.get(f)))
    if (Object.keys(patch).length) await updateSettings(patch)
  } finally {
    pruning = false
  }
}

// ------------------------------------------------------------ per-project view state

let pendingView: Partial<ProjectSettings> = {}
let viewTimer: ReturnType<typeof setTimeout> | undefined
let restoring = false

/** Remember view state of the open project (tabs, sizes, sidebar, PDF zoom). Written after changes settle. */
export function saveProjectView(patch: Partial<ProjectSettings>): void {
  const root = getState().projectRoot
  if (!root || restoring || (getState().collabGuest?.phase ?? 'idle') !== 'idle') return
  pendingView = { ...pendingView, ...patch, pdf: patch.pdf ? { ...pendingView.pdf, ...patch.pdf } : pendingView.pdf }
  clearTimeout(viewTimer)
  viewTimer = setTimeout(() => {
    const st = getState()
    if (!st.projectRoot || !samePath(st.projectRoot, root)) return
    const cur = st.settings.projects[root] ?? {}
    const next = { ...cur, ...pendingView, pdf: pendingView.pdf ? { ...cur.pdf, ...pendingView.pdf } : cur.pdf }
    pendingView = {}
    void updateSettings({ projects: { ...st.settings.projects, [root]: next } })
  }, 600)
}

// Tabs, sidebar and pane sizes are saved whenever they change.
useStore.subscribe((s, prev) => {
  if (!s.projectRoot || s.projectRoot !== prev.projectRoot) return
  if (s.tabs !== prev.tabs || s.activeTab !== prev.activeTab) saveProjectView({ tabs: s.tabs.map((t) => t.path), activeTab: s.activeTab ?? undefined })
  if (s.sidebarView !== prev.sidebarView) saveProjectView({ sidebarView: s.sidebarView })
  if (s.sizes !== prev.sizes) saveProjectView({ sizes: s.sizes })
})

export async function openFolder(path?: string, opts: { shared?: boolean } = {}): Promise<void> {
  const folder = path ?? (await api.dialog.openFolder())
  if (!folder) return
  if (!(await api.fs.exists(folder))) {
    getState().toast(`Folder not found: ${folder}. It was removed from the recent list.`, 'error')
    await pruneRecentFolders()
    return
  }
  if (!(await confirmDiscardAll())) return
  // Opening another folder ends a session in a project someone shared with you.
  const g = getState().collabGuest
  if (!opts.shared && g && g.phase !== 'idle') await api.collab.leave(false)
  closeAll()
  const tree = await api.fs.tree(folder)
  const settings = getState().settings
  const proj = settings.projects[folder] ?? {}
  restoring = true
  useStore.setState({
    projectRoot: folder,
    tree,
    tabs: [],
    activeTab: null,
    lastResult: null,
    pdfPath: null,
    compileOutput: '',
    engine: proj.engine ?? settings.defaultEngine,
    ...(!opts.shared && proj.sidebarView ? { sidebarView: proj.sidebarView as SidebarView } : {}),
    ...(!opts.shared && proj.sizes ? { sizes: { ...getState().sizes, ...proj.sizes } } : {})
  })
  await api.fs.watch(folder)
  await indexProject(tree, getOpenText)
  let root = proj.rootFile && (await api.fs.exists(proj.rootFile)) ? proj.rootFile : await detectRoot(tree)
  if (root && !isInside(root, folder)) root = null
  useStore.setState({ rootFile: root })
  if (opts.shared) {
    restoring = false
    await api.collab.hostClose()
    void refreshActivePackages()
    return
  }
  // Your own project: collaboration starts if its master switch is on.
  void api.collab.hostOpen(folder).then((s) => applyHostState(s))
  const recent = [folder, ...settings.recentFolders.filter((f) => !samePath(f, folder))].slice(0, 10)
  await updateSettings({ lastFolder: folder, recentFolders: recent })
  // Reopen the tabs of last time; files that are gone are skipped without a message.
  const saved = (proj.tabs ?? []).filter((p) => isInside(p, folder))
  const alive = new Set<string>()
  await Promise.all(saved.map(async (p) => (await api.fs.exists(p).catch(() => false)) && alive.add(p)))
  const back = restoreTabs(saved, proj.activeTab, (p) => alive.has(p))
  try {
    for (const p of back.tabs) await openFile(p)
    if (back.active) useStore.setState({ activeTab: back.active })
    else if (root) await openFile(root)
  } finally {
    restoring = false
  }
  if (root) {
    const pdf = stripExt(root) + '.pdf'
    if (await api.fs.exists(pdf)) useStore.setState({ pdfPath: pdf, pdfVersion: getState().pdfVersion + 1 })
  }
  void refreshActivePackages()
}

/**
 * Open a file Windows handed to Kallos (double-click, "Open with"): in the open project,
 * or else with its folder as the project. Cancelling the save prompt opens nothing.
 */
export async function openFromShell(file: string): Promise<void> {
  const inProject = (): boolean => !!getState().projectRoot && isInside(file, getState().projectRoot!)
  if (!inProject()) {
    await openFolder(dirname(file))
    if (!inProject()) return
  }
  await openFile(file)
}

/** Close the open folder (used when leaving a shared project). */
export async function closeProject(force = false): Promise<void> {
  if (!force && !(await confirmDiscardAll())) return
  closeAll()
  await api.fs.watch(null)
  await api.collab.hostClose()
  useStore.setState({ projectRoot: null, tree: null, tabs: [], activeTab: null, rootFile: null, lastResult: null, pdfPath: null, compileOutput: '' })
}

export async function refreshTree(): Promise<void> {
  const root = getState().projectRoot
  if (!root) return
  const tree = await api.fs.tree(root)
  useStore.setState({ tree })
}

export async function openFile(path: string, line?: number, column?: number): Promise<void> {
  const existing = getState().tabs.find((t) => samePath(t.path, path))
  const kind = existing?.kind ?? (await tabKindOf(path))
  if (kind !== 'text') {
    const st = getState()
    if (!existing) useStore.setState({ tabs: [...st.tabs, { path, dirty: false, kind }] })
    useStore.setState({ activeTab: path })
    return
  }
  try {
    await ensureModel(path)
  } catch (e) {
    getState().toast(`Cannot open ${basename(path)}: ${(e as Error).message}`, 'error')
    return
  }
  const st = getState()
  if (!st.tabs.some((t) => samePath(t.path, path))) {
    useStore.setState({ tabs: [...st.tabs, { path, dirty: isDirty(path), kind: 'text' }] })
  }
  useStore.setState({ activeTab: path })
  applyMarkersTo(path)
  if (line) setTimeout(() => revealImpl?.(path, line, column), 0)
}

/**
 * Save / Don't save / Cancel for the unsaved files among `paths` (default: every open tab).
 * The one prompt for closing the window, tabs or the project. True when the caller may go on.
 */
export async function confirmDiscardAll(paths: string[] = getState().tabs.map((t) => t.path)): Promise<boolean> {
  const dirty = paths.filter((p) => isDirty(p))
  if (!dirty.length) return true
  const one = dirty.length === 1
  const choice = await api.dialog.choose(
    one ? `Save changes to ${basename(dirty[0])}?` : `Save changes to ${dirty.length} files?`,
    (one ? '' : dirty.map((p) => basename(p)).join(', ') + '\n\n') + "Your changes will be lost if you don't save them.",
    [one ? 'Save' : 'Save all', "Don't save", 'Cancel']
  )
  if (choice === 2) return false
  if (choice === 0) {
    try {
      for (const p of dirty) await saveFile(p)
    } catch (e) {
      getState().toast(`Could not save: ${(e as Error).message}`, 'error')
      return false
    }
  }
  return true
}

let closing = false
/** The window is closing (X, Alt+F4, taskbar, File > Exit): ask about unsaved files, then let it close. */
export async function requestAppClose(): Promise<void> {
  if (closing) return
  closing = true
  try {
    if (!(await confirmDiscardAll())) return
    await saveSharedDocs().catch((e) => ui('error', 'shared files not saved on exit', String(e)))
    await api.app.closeNow()
  } finally {
    closing = false
  }
}

export async function closeTab(path: string): Promise<void> {
  await closeTabs([path])
}

/** Close several tabs; unsaved ones go through the save prompt first. */
export async function closeTabs(paths: string[]): Promise<void> {
  if (!paths.length || !(await confirmDiscardAll(paths))) return
  const st = getState()
  const gone = (p: string): boolean => paths.some((q) => samePath(p, q))
  const tabs = st.tabs.filter((t) => !gone(t.path))
  let active = st.activeTab
  if (active && gone(active)) {
    const idx = st.tabs.findIndex((t) => samePath(t.path, active))
    const after = st.tabs.slice(idx + 1).find((t) => !gone(t.path)) ?? [...st.tabs.slice(0, idx)].reverse().find((t) => !gone(t.path))
    active = after?.path ?? null
  }
  useStore.setState({ tabs, activeTab: active })
  for (const p of paths) closeModel(p)
}

export async function saveActive(): Promise<void> {
  const p = getState().activeTab
  if (!p) return
  await saveFile(p)
  if (getState().settings.compileOnSave && /\.(tex|bib|sty|cls|tikz)$/i.test(p)) void compileProject()
}

export async function saveEverything(): Promise<void> {
  await saveAll()
}

export async function newFile(dir?: string): Promise<void> {
  const root = getState().projectRoot
  if (!root) return
  const name = await askText('New file name (relative to the project folder):', 'chapter.tex')
  if (!name) return
  const p = resolveIn(dir ?? root, name)
  try {
    await createFile(p)
    await refreshTree()
    await openFile(p)
  } catch (e) {
    getState().toast((e as Error).message, 'error')
  }
}

export async function setRootFile(path: string): Promise<void> {
  const st = getState()
  if (!st.projectRoot) return
  useStore.setState({ rootFile: path })
  const projects = { ...st.settings.projects, [st.projectRoot]: { ...st.settings.projects[st.projectRoot], rootFile: path } }
  await updateSettings({ projects })
  st.toast(`Main document: ${basename(path)}`, 'success')
}

export async function setEngine(engine: EngineId): Promise<void> {
  const st = getState()
  useStore.setState({ engine })
  if (st.projectRoot) {
    const projects = { ...st.settings.projects, [st.projectRoot]: { ...st.settings.projects[st.projectRoot], engine } }
    await updateSettings({ projects })
  }
}

export async function handleFsChanges(paths: string[]): Promise<void> {
  const st = getState()
  let structural = false
  // Viewer tabs (images, PDFs) reload when their file changes; tabs of deleted files close.
  const bumped: Record<string, number> = {}
  for (const p of paths) {
    const t = st.tabs.find((x) => x.kind !== 'text' && samePath(x.path, p))
    if (!t) continue
    if (await api.fs.exists(p)) bumped[key(p)] = (st.fileVersions[key(p)] ?? 0) + 1
    else useStore.setState({ tabs: getState().tabs.filter((x) => x !== t), activeTab: samePath(getState().activeTab, p) ? null : getState().activeTab })
  }
  if (Object.keys(bumped).length) useStore.setState({ fileVersions: { ...getState().fileVersions, ...bumped } })
  for (const p of paths) {
    if (/\.(aux|log|synctex\.gz|fls|fdb_latexmk|out|toc|bbl|blg|bcf|run\.xml|nav|snm|xdv|lof|lot)$/i.test(p)) continue
    if (/\.pdf$/i.test(p)) continue
    structural = true
    if (getEntry(p) && !isShared(p)) {
      const changed = await reloadIfClean(p)
      if (changed) getState().toast(`${basename(p)} changed on disk; reloaded.`)
    }
    if (!(await api.fs.exists(p))) removeFile(p)
    // Files changed by other programs (a reference manager rewriting the .bib) are re-read; open ones index on edit.
    else if (isIndexable(p) && !getEntry(p)) {
      indexText(p, await api.fs.read(p))
      useStore.setState({ outlineVersion: getState().outlineVersion + 1 })
    }
  }
  if (structural && st.projectRoot) {
    await refreshTree()
  }
}

// ------------------------------------------------------------ compile

function magicComment(text: string, keyName: RegExp): string | null {
  for (const line of text.split('\n').slice(0, 30)) {
    const m = new RegExp(`^\\s*%\\s*!\\s*TeX\\s+${keyName.source}\\s*=\\s*(.+?)\\s*$`, 'i').exec(line)
    if (m) return m[1]
  }
  return null
}

function engineFromMagic(text: string): EngineId | null {
  const p = magicComment(text, /(?:TS-)?program/)?.toLowerCase()
  if (!p) return null
  if (p.includes('lualatex')) return 'lualatex'
  if (p.includes('xelatex')) return 'xelatex'
  if (p.includes('latexmk')) return 'latexmk-pdf'
  if (p.includes('pdflatex')) return 'pdflatex'
  return null
}

export async function effectiveRoot(): Promise<string | null> {
  const st = getState()
  const active = st.activeTab
  if (active && extname(active) === '.tex') {
    const text = getOpenText(active) ?? ''
    const r = magicComment(text, /root/)
    if (r) return resolveIn(dirname(active), r)
    if (!st.rootFile && /\\documentclass/.test(text)) return active
  }
  return st.rootFile ?? (active && extname(active) === '.tex' ? active : null)
}

function ui(level: 'info' | 'warn' | 'error', msg: string, extra?: unknown): void {
  void api.app.log(level, msg, extra).catch(() => undefined)
}

const requestBuild = buildQueue((quick) => runCompile(quick).finally(() => useStore.setState({ compiling: false })))

/** `quick`: an automatic live preview build, one pass and no messages (errors still show in Problems and the status bar). */
export function compileProject({ quick = false } = {}): Promise<CompileResult | null> {
  return requestBuild(quick)
}

async function runCompile(quick: boolean): Promise<CompileResult | null> {
  const st = getState()
  const root = await effectiveRoot()
  // Nobody asked for this build, so when it cannot run it must not complain on every edit.
  if (quick && (!root || !st.tex?.found || st.tex.needsSetup)) return null
  if (!root) {
    ui('warn', 'compile skipped: no main document', { active: st.activeTab, project: st.projectRoot })
    st.toast('Open a .tex file or set the main document first.', 'error')
    return null
  }
  let tex = st.tex
  if (!tex?.found) {
    // Start-up detection may not have finished (or TeX was installed later): detect now.
    tex = await api.tex.detect(true).catch(() => null)
    useStore.setState({ tex })
  }
  if (!tex?.found) {
    ui('error', 'compile skipped: no TeX distribution', tex)
    st.toast('No TeX distribution found. See Settings > Build & TeX.', 'error')
    useStore.setState({ showSettings: true, settingsTab: 'build' })
    return null
  }
  if (tex.needsSetup) {
    ui('warn', 'compile skipped: MiKTeX setup unfinished')
    st.toast('MiKTeX has not finished its first-time setup. Click "Finish MiKTeX setup" in the yellow bar.', 'error')
    return null
  }
  await saveSharedDocs()
  await saveAll()
  const rootText = getOpenText(root) ?? (await api.fs.read(root).catch(() => ''))
  const engine = engineFromMagic(rootText) ?? st.engine
  const id = Math.random().toString(36).slice(2)
  useStore.setState({ compiling: true, compileId: id, compileOutput: '' })
  let result: CompileResult
  try {
    result = await api.tex.compile({ id, rootFile: root, engine, tolerant: st.settings.tolerantBuild, shellEscape: st.settings.shellEscape, fast: st.settings.fastBuild, quick })
  } catch (e) {
    ui('error', 'compile IPC failed', String(e))
    getState().toast(`Build crashed: ${(e as Error).message}`, 'error')
    return null
  }
  const after = getState()
  useStore.setState({
    lastResult: result,
    ...(result.pdfPath ? { pdfPath: result.pdfPath, pdfVersion: after.pdfVersion + 1 } : {})
  })
  applyAllMarkers()
  const errs = result.parsed.issues.filter((i) => i.severity === 'error').length
  if (result.needsTexSetup) {
    // Detected during the build: remember it so the banner appears.
    useStore.setState({ tex: { ...(getState().tex ?? tex), needsSetup: true } })
    after.toast('MiKTeX refused to compile because its setup is not finished. Click "Finish MiKTeX setup".', 'error')
  } else if (quick) {
    return result
  } else if (result.status === 'failed') {
    useStore.setState({ showBottom: true, bottomView: 'problems' })
    after.toast(`Build failed${errs ? ` with ${errs} error(s)` : ''}. ${result.hints[0] ?? ''}`, 'error')
  } else if (result.status === 'recovered') {
    after.toast(`Rendered with errors: ${result.recoveredRegions.length} broken block(s) skipped.`, 'info')
  } else if (result.hints.length) {
    after.toast(result.hints[0], 'info')
  }
  return result
}

let settingUp = false

/** Run MiKTeX's first-time setup steps (as the current user) and re-detect TeX. */
export async function finishTexSetup(): Promise<boolean> {
  if (settingUp) return false
  settingUp = true
  const id = 'setup-' + Math.random().toString(36).slice(2)
  useStore.setState({ compileId: id, compileOutput: '[Kallos] Finishing the MiKTeX setup. This can take a minute…\n', showBottom: true, bottomView: 'output', settingUpTex: true })
  try {
    const tex = await api.tex.finishSetup(id)
    useStore.setState({ tex })
    if (tex.needsSetup) {
      getState().toast('MiKTeX still is not ready. See the Output panel for details.', 'error')
      return false
    }
    getState().toast('MiKTeX is ready. Compiling…', 'success')
    void compileProject()
    return true
  } catch (e) {
    getState().toast(`MiKTeX setup failed: ${(e as Error).message}`, 'error')
    return false
  } finally {
    settingUp = false
    useStore.setState({ settingUpTex: false })
  }
}

export async function stopCompile(): Promise<void> {
  await api.tex.stop()
}

export function engineLabel(id: EngineId): string {
  return ENGINES.find((e) => e.id === id)?.label ?? id
}

// ------------------------------------------------------------ diagnostics

function issuesFor(path: string, result: CompileResult | null): LogIssue[] {
  if (!result) return []
  return result.parsed.issues.filter((i) => i.file && samePath(i.file, path) && i.line)
}

const lineMarkIds = new Map<string, string[]>()

export function applyMarkersTo(path: string): void {
  const e = getEntry(path)
  if (!e) return
  const result = getState().lastResult
  const issues = issuesFor(path, result)
  const markers: monaco.editor.IMarkerData[] = issues.map((i) => {
    const line = Math.min(i.line!, e.model.getLineCount())
    // Underline the token TeX stopped at when the context shows it; else the whole line.
    const spot = errorSpot(i.context)
    const cols = spot && spotColumns(spot, e.model.getLineContent(line))
    return {
      severity:
        i.severity === 'error'
          ? monaco.MarkerSeverity.Error
          : i.severity === 'warning'
            ? monaco.MarkerSeverity.Warning
            : monaco.MarkerSeverity.Info,
      message: i.message + (i.context ? `\n${i.context}` : ''),
      source: i.source ?? 'LaTeX',
      startLineNumber: line,
      startColumn: cols ? cols[0] : 1,
      endLineNumber: line,
      endColumn: cols ? cols[1] : e.model.getLineMaxColumn(line)
    }
  })
  // Error lines get a tinted background and a mark in the gutter, warnings only the mark.
  const lineMarks = issues
    .filter((i) => i.severity === 'error' || i.severity === 'warning')
    .map((i) => {
      const line = Math.min(i.line!, e.model.getLineCount())
      const err = i.severity === 'error'
      return {
        range: new monaco.Range(line, 1, line, 1),
        options: { isWholeLine: true, className: err ? 'err-line' : undefined, linesDecorationsClassName: err ? 'err-gutter' : 'warn-gutter' }
      }
    })
  lineMarkIds.set(path, e.model.deltaDecorations(lineMarkIds.get(path) ?? [], lineMarks))
  for (const r of result?.recoveredRegions ?? []) {
    if (!samePath(r.file, path)) continue
    markers.push({
      severity: monaco.MarkerSeverity.Info,
      message: `Skipped in the tolerant build (${r.reason}). Fix this block to render it.`,
      source: 'Kallos',
      startLineNumber: r.startLine,
      startColumn: 1,
      endLineNumber: Math.min(r.endLine, e.model.getLineCount()),
      endColumn: e.model.getLineMaxColumn(Math.min(r.endLine, e.model.getLineCount()))
    })
  }
  monaco.editor.setModelMarkers(e.model, 'latex', markers)
}

export function applyAllMarkers(): void {
  for (const t of getState().tabs) applyMarkersTo(t.path)
}

export function gotoIssue(i: LogIssue): void {
  if (!i.file) return
  void openFile(i.file, i.line ?? 1)
}

// ------------------------------------------------------------ SyncTeX

function recoveryMap(): { recoveryDir: string; projectDir: string } | undefined {
  const r = getState().lastResult
  if (r?.recovered && r.recoveryDir && samePath(r.pdfPath, getState().pdfPath)) {
    return { recoveryDir: r.recoveryDir, projectDir: dirname(r.rootFile) }
  }
  return undefined
}

export async function forwardSync(path?: string, line?: number, column?: number): Promise<void> {
  const st = getState()
  const p = path ?? st.activeTab
  if (!p || !st.pdfPath) return
  const ln = line ?? st.cursor.line
  const col = column ?? st.cursor.column
  const res = await api.tex.forward(st.pdfPath, p, ln, col, recoveryMap())
  if (!res.length) {
    st.toast('No PDF location found for this line (compile first?).')
    return
  }
  const page = res[0].page
  // SyncTeX returns one record per box; drop duplicates and tiny boxes inside bigger ones.
  const seen = new Set<string>()
  const all = res
    .filter((r) => r.page === page)
    .map((r) => ({ x: r.h, y: r.v - r.height, w: Math.max(r.width, 8), h: Math.max(r.height, 6) }))
    .filter((r) => {
      const k = `${r.x.toFixed(1)}|${r.y.toFixed(1)}|${r.w.toFixed(1)}|${r.h.toFixed(1)}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
  const inside = (a: typeof all[0], b: typeof all[0]): boolean =>
    a !== b && a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.w <= b.x + b.w + 1 && a.y + a.h <= b.y + b.h + 1
  const rects = all.filter((a) => !all.some((b) => inside(a, b))).slice(0, 12)
  useStore.setState({ forward: { page, rects, nonce: Date.now() }, showPdf: true })
}

export async function inverseSync(page: number, x: number, y: number): Promise<void> {
  const st = getState()
  if (!st.pdfPath) return
  const r = await api.tex.inverse(st.pdfPath, page, x, y, recoveryMap())
  if (!r) return
  if (!/\.(tex|ltx|tikz|sty|cls|bib)$/i.test(r.file)) {
    st.toast(`That spot comes from ${basename(r.file)} (generated file).`)
    return
  }
  await openFile(r.file, r.line, r.column || 1)
  focusEditor()
}

export function projectRelative(p: string): string {
  const root = getState().projectRoot
  if (!root) return p
  return isInside(p, root) ? p.slice(root.length + 1).replace(/\\/g, '/') : p
}

export function absFromProject(rel: string): string | null {
  const root = getState().projectRoot
  if (!root) return null
  const p = resolveIn(root, rel.replace(/\//g, '\\'))
  return isInside(p, root) || samePath(p, root) ? p : null
}

export { key, join }
