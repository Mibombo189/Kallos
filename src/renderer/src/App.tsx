import { BookMarked, Bot, Files, House, ListTree, Search, Settings, Users } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { api } from './api'
import { AgentPanel } from './components/AgentPanel'
import { EditorColumn } from './components/EditorColumn'
import { PdfViewer } from './components/PdfViewer'
import { PromptHost } from './components/Prompt'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { StatusBar } from './components/StatusBar'
import { TitleBar } from './components/TitleBar'
import { Splitter } from './components/ui'
import { NewProjectDialog, showNewProject } from './components/Welcome'
import { InsertGridDialog } from './components/InsertGrid'
import { initCompletionData } from './editor/completion'
import { monaco } from './editor/monaco'
import { applyAccent, closeTab, compileProject, handleFsChanges, newFile, openFolder, openFromShell, pruneRecentFolders, requestAppClose, saveActive, saveEverything, forwardSync, updateSettings, zoomBy } from './project'
import { runEditorAction, toggleMathPreview } from './components/Editor'
import { getState, useStore, type SidebarView } from './store'
import { refreshAiReady } from './agent/ready'
import { initCollab } from './collab/session'
import { closeCurrentProject } from './collab/open'
import { initPackageWatch } from './pkgWatch'
import { initAutosave } from './editor/autosave'
import { CollabNotice, JoinDialog } from './components/CollabDialogs'
import { droppedPaths, importInto, inAppDrag, isFileDrag } from './importFiles'
import { basename } from './util/paths'

function ActivityBar(): ReactNode {
  const st = useStore()
  const toggle = (v: SidebarView): void => {
    if (st.showSidebar && st.sidebarView === v) useStore.setState({ showSidebar: false })
    else useStore.setState({ showSidebar: true, sidebarView: v })
  }
  // On the home screen the panel buttons have nothing to show.
  const home = !st.projectRoot && !st.activeTab
  return (
    <div className="activitybar">
      {st.projectRoot && (
        <>
          <button className="icon-btn" title="Close project (back to the home screen)" aria-label="Close project (back to the home screen)" onClick={() => void closeCurrentProject()}>
            <House size={19} />
          </button>
          <div className="activity-sep" />
        </>
      )}
      {!home && (
        <>
          <button className={`icon-btn ${st.showSidebar && st.sidebarView === 'files' ? 'active' : ''}`} title="Explorer" aria-label="Explorer" onClick={() => toggle('files')}>
            <Files size={19} />
          </button>
          <button className={`icon-btn ${st.showSidebar && st.sidebarView === 'search' ? 'active' : ''}`} title="Search in files (Ctrl+Shift+F)" aria-label="Search in files (Ctrl+Shift+F)" onClick={() => toggle('search')}>
            <Search size={19} />
          </button>
          <button className={`icon-btn ${st.showSidebar && st.sidebarView === 'outline' ? 'active' : ''}`} title="Structure" aria-label="Structure" onClick={() => toggle('outline')}>
            <ListTree size={19} />
          </button>
          <button className={`icon-btn ${st.showSidebar && st.sidebarView === 'references' ? 'active' : ''}`} title="References (.bib)" aria-label="References (.bib)" onClick={() => toggle('references')}>
            <BookMarked size={19} />
          </button>
          <button className={`icon-btn ${st.showSidebar && st.sidebarView === 'people' ? 'active' : ''}`} title="Collaboration" aria-label="Collaboration" onClick={() => toggle('people')} style={{ position: 'relative' }}>
            <Users size={19} />
            {!!st.collab?.online && <span className="activity-badge">{st.collab.online}</span>}
          </button>
        </>
      )}
      <div className="spacer" />
      {st.settings.aiEnabled && (
        <button className={`icon-btn ${st.showAgent ? 'active' : ''}`} title="AI assistant (Ctrl+Shift+A)" aria-label="AI assistant (Ctrl+Shift+A)" onClick={() => useStore.setState({ showAgent: !st.showAgent })}>
          <Bot size={19} />
        </button>
      )}
      <button className="icon-btn" title="Settings (Ctrl+,)" aria-label="Settings (Ctrl+,)" onClick={() => useStore.setState({ showSettings: true })} style={{ marginBottom: 8 }}>
        <Settings size={18} />
      </button>
    </div>
  )
}

/** Files dragged in from File Explorer: show where they go; drops outside the tree go to the project root. */
function DropOverlay(): ReactNode {
  const root = useStore((s) => s.projectRoot)
  const [over, setOver] = useState(false)
  useEffect(() => {
    const external = (e: DragEvent): boolean => isFileDrag(e.dataTransfer) && !inAppDrag()
    // While something is dragged over the window, dragover keeps firing (at least
    // every ~350 ms, even when the mouse is still). If it stops (drop anywhere,
    // Esc, pointer left the window), hide.
    let watchdog: ReturnType<typeof setTimeout> | null = null
    const hide = (): void => {
      if (watchdog) clearTimeout(watchdog)
      watchdog = null
      setOver(false)
    }
    const show = (): void => {
      setOver(true)
      if (watchdog) clearTimeout(watchdog)
      watchdog = setTimeout(hide, 1000)
    }
    const onLeave = (e: DragEvent): void => {
      if (!e.relatedTarget) hide()
    }
    const onOver = (e: DragEvent): void => {
      // Always prevent the default, or Chromium navigates to the dropped file.
      e.preventDefault()
      // Tree items dropped outside the tree go nowhere (the tree handles its own drops).
      if (e.dataTransfer) e.dataTransfer.dropEffect = external(e) ? (e.ctrlKey ? 'copy' : 'move') : 'none'
      if (external(e)) show()
    }
    // Capture phase: runs even when the Explorer handles the drop and stops propagation.
    const onDropCapture = (): void => hide()
    const onDrop = (e: DragEvent): void => {
      e.preventDefault()
      hide()
      if (!e.dataTransfer || !external(e)) return
      void importInto(droppedPaths(e.dataTransfer), undefined, e.ctrlKey ? 'copy' : 'move')
    }
    window.addEventListener('dragenter', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDropCapture, true)
    window.addEventListener('drop', onDrop)
    window.addEventListener('dragend', hide)
    return () => {
      hide()
      window.removeEventListener('dragenter', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDropCapture, true)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('dragend', hide)
    }
  }, [])
  if (!over) return null
  return (
    <div className="drop-overlay">
      <div>
        {root ? (
          <>
            Drop to <b>move</b> into <b>{basename(root)}</b> (or onto a folder in the Explorer). Hold Ctrl to copy instead.
          </>
        ) : (
          <>Drop a folder to open it as a project</>
        )}
      </div>
    </div>
  )
}

function Toasts(): ReactNode {
  const toasts = useStore((s) => s.toasts)
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.text}
        </div>
      ))}
    </div>
  )
}

/** Keep the editor usable: shrink the PDF pane when side panels need room. */
function clampSizes(): void {
  const st = getState()
  const w = window.innerWidth
  const s = { ...st.sizes }
  s.agent = Math.min(s.agent, Math.max(300, w / 3))
  const fixed = 46 + (st.showSidebar ? s.sidebar : 0) + (st.showAgent ? s.agent : 0)
  const room = w - fixed - 420
  if (s.pdf > room) s.pdf = Math.max(260, room)
  if (s.pdf !== st.sizes.pdf || s.agent !== st.sizes.agent) useStore.setState({ sizes: s })
}

export function App(): ReactNode {
  const st = useStore()

  // Boot
  useEffect(() => {
    let off: (() => void) | undefined
    ;(async () => {
      // TeX detection first and independent of everything else, so a later
      // failure in start-up can never leave the IDE without a TeX distribution.
      void api.tex
        .detect()
        .then((tex) => useStore.setState({ tex }))
        .catch((e) => void api.app.log('error', 'boot: tex detect failed', String(e)))
      const status = (t: string): void => void api.app.bootStatus(t).catch(() => undefined)
      try {
        status('Loading settings…')
        // First start after the setup wizard: its choices change settings, so apply them before loading.
        const firstRun = await api.app.firstRun().catch(() => null)
        const settings = await api.settings.get()
        document.documentElement.dataset.theme = settings.theme
        monaco.editor.setTheme(settings.theme === 'dark' ? 'texide-dark' : 'texide-light')
        useStore.setState({ settings, engine: settings.defaultEngine })
        applyAccent(settings.accentColor)
        await refreshAiReady()
        status('Loading completion data…')
        await initCompletionData().catch((e) => void api.app.log('error', 'boot: completion data failed', String(e)))
        initCollab()
        initPackageWatch()
        initAutosave()
        await pruneRecentFolders()
        if (firstRun?.download) getState().toast('Kallos is downloading its built-in AI (3.4 GB). You can keep working; progress is in Settings › AI assistant.', 'info', 12000)
        if (firstRun?.pinTip) getState().toast('To pin Kallos to the taskbar, right-click its icon in the taskbar and choose “Pin to taskbar”.', 'info', 12000)
        // Started by clicking an invitation link?
        const invite = await api.collab.pendingInvite().catch(() => null)
        if (invite) {
          useStore.setState({ showJoin: { link: invite } })
          return
        }
        // Started by double-clicking a .tex/.bib file?
        const file = await api.app.pendingFile().catch(() => null)
        if (file) await openFromShell(file)
        // Otherwise start on the home screen; recent projects are one click away there.
        void api.app.log('info', 'boot complete', { folder: getState().projectRoot, root: getState().rootFile })
      } catch (e) {
        void api.app.log('error', 'boot failed', String((e as Error)?.stack ?? e))
        getState().toast(`Start-up problem: ${(e as Error).message}`, 'error')
      } finally {
        status('Ready')
        void api.app.ready()
      }
    })()
    const offOut = api.tex.onOutput((id, chunk) => {
      const s = getState()
      if (id !== s.compileId) return
      const next = s.compileOutput + chunk
      useStore.setState({ compileOutput: next.length > 400_000 ? next.slice(-300_000) : next })
    })
    const offFs = api.fs.onChanged((paths) => void handleFsChanges(paths))
    const offInvite = api.collab.onInviteLink((link) => useStore.setState({ showJoin: { link } }))
    const offOpen = api.app.onOpenFile((p) => void openFromShell(p))
    const offClose = api.app.onCloseRequest(() => void requestAppClose())
    off = () => {
      offOut()
      offFs()
      offInvite()
      offOpen()
      offClose()
    }
    window.addEventListener('resize', clampSizes)
    const onFocus = (): void => void pruneRecentFolders()
    window.addEventListener('focus', onFocus)
    return () => {
      off?.()
      window.removeEventListener('resize', clampSizes)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  useEffect(() => clampSizes(), [st.showAgent, st.showSidebar, st.showPdf])

  // Global shortcuts (the editor handles its own when focused).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const ctrl = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      if (ctrl && !e.shiftKey && k === 'f') {
        // Find in the open file (the PDF pane and the editor handle Ctrl+F themselves when focused).
        const t = e.target as HTMLElement | null
        if (e.defaultPrevented || t?.closest?.('.pdf-col, .monaco-editor')) return
        e.preventDefault()
        runEditorAction('actions.find')
      } else if (ctrl && e.shiftKey && k === 'f') {
        e.preventDefault()
        useStore.setState({ showSidebar: true, sidebarView: 'search' })
        setTimeout(() => window.dispatchEvent(new Event('texide:focus-search')), 50)
      } else if (ctrl && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        zoomBy(0.05)
      } else if (ctrl && e.key === '-') {
        e.preventDefault()
        zoomBy(-0.05)
      } else if (ctrl && e.key === '0') {
        e.preventDefault()
        zoomBy(null)
      } else if (e.key === 'F5') {
        e.preventDefault()
        void compileProject()
      } else if (ctrl && e.key === 'Enter') {
        e.preventDefault()
        void compileProject()
      } else if (ctrl && e.shiftKey && k === 'a') {
        e.preventDefault()
        if (getState().settings.aiEnabled) useStore.setState({ showAgent: !getState().showAgent })
        else getState().toast('The AI assistant is turned off. Turn it on in Settings › AI assistant.')
      } else if (ctrl && e.shiftKey && k === 's') {
        e.preventDefault()
        void saveEverything()
      } else if (ctrl && !e.shiftKey && k === 's') {
        e.preventDefault()
        void saveActive()
      } else if (ctrl && !e.shiftKey && k === 'w') {
        // preventDefault also keeps the default window menu's Ctrl+W (close window) from firing.
        e.preventDefault()
        const a = getState().activeTab
        if (a) void closeTab(a)
      } else if (ctrl && k === 'o') {
        e.preventDefault()
        void openFolder()
      } else if (ctrl && e.shiftKey && k === 'n') {
        e.preventDefault()
        showNewProject()
      } else if (ctrl && k === 'n') {
        e.preventDefault()
        void newFile()
      } else if (ctrl && k === 'j') {
        e.preventDefault()
        useStore.setState({ showBottom: !getState().showBottom })
      } else if (ctrl && e.altKey && k === 'b') {
        e.preventDefault()
        useStore.setState({ showSidebar: !getState().showSidebar })
      } else if (ctrl && e.altKey && k === 'p') {
        e.preventDefault()
        useStore.setState({ showPdf: !getState().showPdf })
      } else if (ctrl && e.altKey && k === 'm') {
        e.preventDefault()
        toggleMathPreview()
      } else if (ctrl && e.altKey && k === 'j') {
        e.preventDefault()
        void forwardSync()
      } else if (ctrl && e.key === ',') {
        e.preventDefault()
        useStore.setState({ showSettings: true })
      } else if (e.altKey && !ctrl && !e.shiftKey && k === 'z') {
        e.preventDefault()
        void updateSettings({ wordWrap: !getState().settings.wordWrap })
      } else if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
        // Keyboard right-click: open the focused item's menu (the editor has its own).
        const t = document.activeElement as HTMLElement | null
        if (!t || t === document.body || t.closest('.monaco-editor, .menu-pop')) return
        e.preventDefault()
        const r = t.getBoundingClientRect()
        t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + Math.min(24, r.width / 2), clientY: r.top + Math.min(r.height, 28) }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const resize = (k: 'sidebar' | 'pdf' | 'agent', d: number): void => {
    const s = { ...getState().sizes }
    if (k === 'sidebar') s.sidebar = Math.max(160, Math.min(520, s.sidebar + d))
    if (k === 'pdf') s.pdf = Math.max(260, Math.min(window.innerWidth - 500, s.pdf - d))
    if (k === 'agent') s.agent = Math.max(300, Math.min(760, s.agent - d))
    useStore.setState({ sizes: s })
  }

  // The home screen (nothing open) has its own recent-projects panel: no empty side panes next to it.
  const home = !st.projectRoot && !st.activeTab
  return (
    <div className="app">
      <TitleBar />
      <div className="ide-main">
        <ActivityBar />
        {st.showSidebar && !home && (
          <>
            <Sidebar />
            <Splitter onDrag={(d) => resize('sidebar', d)} />
          </>
        )}
        <EditorColumn />
        {st.showPdf && !home && (
          <>
            <Splitter onDrag={(d) => resize('pdf', d)} />
            <PdfViewer />
          </>
        )}
        {st.showAgent && st.settings.aiEnabled && (
          <>
            <Splitter onDrag={(d) => resize('agent', d)} />
            <AgentPanel />
          </>
        )}
      </div>
      {st.settings.showStatusBar && <StatusBar />}
      <SettingsDialog />
      <NewProjectDialog />
      <InsertGridDialog />
      <PromptHost />
      <DropOverlay />
      <JoinDialog />
      <CollabNotice />
      <Toasts />
    </div>
  )
}
