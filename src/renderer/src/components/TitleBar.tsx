import { Bot, FileText, Loader2, Play, ShieldAlert, Square, Users } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { ENGINES, type EngineId } from '@shared/types'
import { api } from '../api'
import {
  compileProject,
  forwardSync,
  closeTab,
  newFile,
  openFolder,
  pruneRecentFolders,
  requestAppClose,
  saveActive,
  saveEverything,
  setEngine,
  setShellEscape,
  stopCompile,
  updateSettings,
  zoomBy
} from '../project'
import { livePreviewOn } from '../livePreview'
import { getState, useStore } from '../store'
import { basename, dirname, join } from '../util/paths'
import { wordCount } from '../util/wordCount'
import { closeCurrentProject } from '../collab/open'
import { PopupMenu, type MenuEntry } from './ui'
import { showNewProject } from './Welcome'
import { getEditor, runEditorAction, toggleMathPreview } from './Editor'
import { showInsertGrid } from './InsertGrid'
import { askText } from './Prompt'
import logoUrl from '../assets/kallos-logo.svg'
import { importFilesDialog, importFoldersDialog } from '../importFiles'

/** Ask for a package (pre-filled from \usepackage{…} at the cursor) and open its CTAN page. */
async function openPackageDocs(): Promise<void> {
  let guess = ''
  const ed = getEditor()
  const pos = ed?.getPosition()
  if (ed && pos) {
    const line = ed.getModel()?.getLineContent(pos.lineNumber) ?? ''
    const m = /\\(?:usepackage|RequirePackage|documentclass)(?:\[[^\]]*\])?\{([^}]*)\}/.exec(line)
    if (m) {
      // Pick the comma-separated name under the cursor, or the first one.
      const names = m[1].split(',').map((s) => s.trim())
      guess = names[0] ?? ''
    }
  }
  const name = await askText('Package or class name (opens its documentation on CTAN):', guess)
  if (name) void api.shell.openExternal(`https://ctan.org/pkg/${encodeURIComponent(name.trim())}`)
}

/** Words in the selection, or in the whole active file. */
function showWordCount(): void {
  const ed = getEditor()
  const model = ed?.getModel()
  if (!ed || !model) return getState().toast('Open a .tex file to count its words.', 'info')
  const sel = ed.getSelection()
  const selected = sel && !sel.isEmpty() ? model.getValueInRange(sel) : ''
  const n = wordCount(selected || model.getValue())
  getState().toast(`${n.toLocaleString()} ${n === 1 ? 'word' : 'words'} ${selected ? 'in the selection' : `in ${basename(model.uri.path)}`} (text only: no math, comments or commands).`, 'info')
}

// Files LaTeX tools write next to the main document; all are rebuilt by the next compile.
const AUX_EXTS = ['.aux', '.log', '.toc', '.out', '.synctex.gz', '.fls', '.fdb_latexmk', '.bbl', '.blg', '.bcf', '.run.xml', '.nav', '.snm', '.lof', '.lot', '.idx', '.ind', '.ilg']

async function cleanAuxFiles(): Promise<void> {
  const root = getState().rootFile
  if (!root) return
  const stem = join(dirname(root), basename(root).replace(/\.tex$/i, ''))
  let n = 0
  for (const ext of AUX_EXTS) {
    if (await api.fs.exists(stem + ext)) {
      await api.fs.remove(stem + ext)
      n++
    }
  }
  getState().toast(n ? `Deleted ${n} auxiliary file(s).` : 'No auxiliary files to clean.', 'info')
}

async function showAbout(): Promise<void> {
  const info = await api.app.info()
  const tex = getState().tex
  getState().toast(`Kallos ${info.version} · Electron ${info.electron} · ${tex?.found ? tex.version || tex.distribution : 'no TeX distribution'}`, 'info')
}

function useMenus(): Record<string, MenuEntry[]> {
  const st = useStore()
  const hasProject = !!st.projectRoot
  return {
    File: [
      { label: 'New Project…', shortcut: 'Ctrl+Shift+N', action: () => showNewProject() },
      { label: 'Open Folder…', shortcut: 'Ctrl+O', action: () => void openFolder() },
      { label: 'Join Shared Project…', action: () => useStore.setState({ showJoin: {} }) },
      { label: 'Share Project…', action: () => useStore.setState({ showSidebar: true, sidebarView: 'people' }), disabled: !hasProject || st.collab?.role === 'guest' },
      { separator: true },
      { label: 'New File…', shortcut: 'Ctrl+N', action: () => void newFile(), disabled: !hasProject },
      { label: 'Import Files…', action: () => void importFilesDialog(), disabled: !hasProject },
      { label: 'Import Folder…', action: () => void importFoldersDialog(), disabled: !hasProject },
      { label: 'Save', shortcut: 'Ctrl+S', action: () => void saveActive(), disabled: !st.activeTab },
      { label: 'Save All', shortcut: 'Ctrl+Shift+S', action: () => void saveEverything(), disabled: !st.tabs.length },
      { label: 'Close Tab', shortcut: 'Ctrl+W', action: () => st.activeTab && void closeTab(st.activeTab), disabled: !st.activeTab },
      { separator: true },
      { label: 'Reveal Project Folder', action: () => st.projectRoot && void api.fs.reveal(st.projectRoot), disabled: !hasProject },
      { label: 'Close Project', action: () => void closeCurrentProject(), disabled: !hasProject },
      ...(st.settings.recentFolders.length ? [{ separator: true }] : []),
      ...st.settings.recentFolders.slice(0, 5).map((f) => ({ label: basename(f), action: () => void openFolder(f) })),
      { separator: true },
      { label: 'Settings', shortcut: 'Ctrl+,', action: () => useStore.setState({ showSettings: true }) },
      { label: 'Exit', shortcut: 'Alt+F4', action: () => void requestAppClose() }
    ],
    Edit: [
      { label: 'Undo', shortcut: 'Ctrl+Z', action: () => runEditorAction('undo') },
      { label: 'Redo', shortcut: 'Ctrl+Y', action: () => runEditorAction('redo') },
      { separator: true },
      { label: 'Find', shortcut: 'Ctrl+F', action: () => runEditorAction('actions.find') },
      { label: 'Replace', shortcut: 'Ctrl+H', action: () => runEditorAction('editor.action.startFindReplaceAction') },
      {
        label: 'Find in Project…',
        shortcut: 'Ctrl+Shift+F',
        disabled: !hasProject,
        action: () => {
          useStore.setState({ showSidebar: true, sidebarView: 'search' })
          setTimeout(() => window.dispatchEvent(new Event('texide:focus-search')), 50)
        }
      },
      { separator: true },
      { label: 'Toggle Comment', shortcut: 'Ctrl+/', action: () => runEditorAction('editor.action.commentLine') },
      { label: 'Fix Indentation', shortcut: 'Shift+Alt+F', action: () => runEditorAction('kallos.fixIndentation'), disabled: !st.activeTab },
      { label: 'Insert Table/Matrix…', action: () => showInsertGrid(), disabled: !st.activeTab },
      { label: 'Go to Line…', shortcut: 'Ctrl+G', action: () => runEditorAction('editor.action.gotoLine') },
      { label: 'Word Count', action: () => showWordCount(), disabled: !st.activeTab },
      { label: 'Command Palette…', shortcut: 'F1', action: () => runEditorAction('editor.action.quickCommand') }
    ],
    View: [
      { label: 'Sidebar', shortcut: 'Ctrl+Alt+B', checked: st.showSidebar, action: () => useStore.setState({ showSidebar: !st.showSidebar }) },
      { label: 'PDF Viewer', shortcut: 'Ctrl+Alt+P', checked: st.showPdf, action: () => useStore.setState({ showPdf: !st.showPdf }) },
      ...(st.settings.aiEnabled
        ? [{ label: 'AI Assistant', shortcut: 'Ctrl+Shift+A', checked: st.showAgent, action: () => useStore.setState({ showAgent: !st.showAgent }) }]
        : []),
      { label: 'Messages / Log Panel', shortcut: 'Ctrl+J', checked: st.showBottom, action: () => useStore.setState({ showBottom: !st.showBottom }) },
      { label: 'Live Math Preview', shortcut: 'Ctrl+Alt+M', checked: st.settings.mathPreview, action: () => toggleMathPreview() },
      { label: 'Word Wrap', shortcut: 'Alt+Z', checked: st.settings.wordWrap, action: () => void updateSettings({ wordWrap: !st.settings.wordWrap }) },
      { separator: true },
      { label: 'Zoom In', shortcut: 'Ctrl+=', action: () => zoomBy(0.05) },
      { label: 'Zoom Out', shortcut: 'Ctrl+-', action: () => zoomBy(-0.05) },
      { label: 'Reset Zoom', shortcut: 'Ctrl+0', action: () => zoomBy(null) },
      { separator: true },
      { label: 'Dark Theme', checked: st.settings.theme === 'dark', action: () => void updateSettings({ theme: 'dark' }) },
      { label: 'Light Theme', checked: st.settings.theme === 'light', action: () => void updateSettings({ theme: 'light' }) },
      { label: 'Dark PDF Pages', checked: st.settings.pdfDarkMode, action: () => void updateSettings({ pdfDarkMode: !st.settings.pdfDarkMode }) },
      { separator: true },
      { label: 'Toggle Developer Tools', action: () => void api.app.toggleDevTools() }
    ],
    Build: [
      { label: 'Compile', shortcut: 'F5 / Ctrl+Enter', action: () => void compileProject(), disabled: !hasProject && !st.activeTab },
      { label: 'Stop', action: () => void stopCompile(), disabled: !st.compiling },
      { label: 'Show in PDF (forward search)', shortcut: 'Ctrl+Alt+J', action: () => void forwardSync() },
      { label: 'Open PDF Externally', action: () => st.pdfPath && void api.shell.openPath(st.pdfPath), disabled: !st.pdfPath },
      { label: 'Clean Auxiliary Files', action: () => void cleanAuxFiles(), disabled: !st.rootFile || st.compiling },
      { separator: true },
      { label: 'Run even with errors (tolerant build)', checked: st.settings.tolerantBuild, action: () => void updateSettings({ tolerantBuild: !st.settings.tolerantBuild }) },
      { label: 'Compile on save', checked: st.settings.compileOnSave, action: () => void updateSettings({ compileOnSave: !st.settings.compileOnSave }) },
      { label: st.collab ? 'Live preview (always on while collaborating)' : 'Live preview (compile while typing)', checked: livePreviewOn(st.settings.livePreview, st.collab), disabled: !!st.collab, action: () => void updateSettings({ livePreview: !st.settings.livePreview }) },
      { label: 'Allow shell escape', checked: st.settings.shellEscape, action: () => void setShellEscape(!st.settings.shellEscape) },
      { separator: true },
      ...ENGINES.map((e) => ({ label: e.label, checked: st.engine === e.id, action: () => void setEngine(e.id) }))
    ],
    Help: [
      { label: 'Keyboard shortcuts', action: () => getState().toast('F5/Ctrl+Enter compile · Ctrl+S save · Ctrl+W close tab · Ctrl+Alt+J PDF sync · Ctrl+click PDF → source · Ctrl+Space completion · Ctrl+Shift+A AI', 'info') },
      { label: 'Package documentation…', action: () => void openPackageDocs() },
      { label: 'TeX distribution status', action: () => useStore.setState({ showSettings: true, settingsTab: 'build' }) },
      { label: 'Open log folder', action: async () => void api.fs.reveal(await api.app.logPath()) },
      { separator: true },
      { label: 'About Kallos', action: () => void showAbout() }
    ]
  }
}

export function TitleBar(): ReactNode {
  const st = useStore()
  const menus = useMenus()
  const [open, setOpen] = useState<{ name: string; x: number; y: number } | null>(null)

  const compileDisabled = !st.projectRoot && !st.activeTab
  return (
    <div className="titlebar">
      <div className="brand">
        <img className="brand-logo" src={logoUrl} alt="" draggable={false} />
        <span className="brand-name">Kallos</span>
      </div>
      <div className="menubar no-drag">
        {Object.keys(menus).map((name) => (
          <button
            key={name}
            className={`menu-btn ${open?.name === name ? 'open' : ''}`}
            onMouseDown={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
              if (name === 'File') void pruneRecentFolders()
              setOpen(open?.name === name ? null : { name, x: r.left, y: r.bottom + 4 })
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ArrowDown') return
              e.preventDefault()
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
              setOpen({ name, x: r.left, y: r.bottom + 4 })
            }}
            aria-haspopup="menu"
            onMouseEnter={(e) => {
              if (open && open.name !== name) {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                setOpen({ name, x: r.left, y: r.bottom + 4 })
              }
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {open && <PopupMenu x={open.x} y={open.y} items={menus[open.name]} onClose={() => setOpen(null)} />}
      <div className="title-center">
        {st.projectRoot ? basename(st.projectRoot) : 'No folder open'}
        {st.rootFile && (
          <span style={{ color: 'var(--text-faint)' }}>
            {'  ·  '}
            <FileText size={12} style={{ verticalAlign: -2 }} /> {basename(st.rootFile)}
          </span>
        )}
      </div>
      <div className="toolbar">
        {st.collab?.role === 'guest' ? (
          <button className="chip on" title="A project shared with you: show the people" onClick={() => useStore.setState({ showSidebar: true, sidebarView: 'people' })}>
            <Users size={14} />
            <span className="chip-label">
              Shared by {st.collabGuest?.ownerName} · {st.collab.access === 'write' ? 'can edit' : 'read only'}
            </span>
          </button>
        ) : (
          st.projectRoot && (
            <button
              className={`chip ${st.collabHost?.enabled ? 'on' : ''}`}
              title="Share this project: invite people, set their access, see who is here"
              onClick={() => useStore.setState({ showSidebar: true, sidebarView: 'people' })}
            >
              <Users size={14} />
              <span className="chip-label">Share{st.collab?.online ? ` · ${st.collab.online} here` : ''}</span>
            </button>
          )
        )}
        <button
          className={`chip ${st.settings.tolerantBuild ? 'on' : ''}`}
          title="Run even with errors: if the build fails, skip the broken blocks (e.g. an unfinished environment or a missing brace) and still render the rest."
          onClick={() => void updateSettings({ tolerantBuild: !st.settings.tolerantBuild })}
        >
          <ShieldAlert size={14} />
          <span className="chip-label">Run with errors</span>
        </button>
        <select
          className="engine-select"
          value={st.engine}
          title={ENGINES.find((e) => e.id === st.engine)?.description}
          onChange={(e) => void setEngine(e.target.value as EngineId)}
        >
          {ENGINES.map((e) => (
            <option key={e.id} value={e.id}>
              {e.label}
            </option>
          ))}
        </select>
        {st.compiling ? (
          <button className="btn compile-btn" onClick={() => void stopCompile()} title="Stop the build">
            <Loader2 size={14} className="spin" /> <span className="compile-label">Building</span> <Square size={11} />
          </button>
        ) : (
          <button className="btn primary compile-btn" disabled={compileDisabled} onClick={() => void compileProject()} title="Compile (F5 / Ctrl+Enter)">
            <Play size={14} /> <span className="compile-label">Compile</span>
          </button>
        )}
        {st.settings.aiEnabled && (
          <button
            className={`icon-btn ${st.showAgent ? 'active' : ''}`}
            title="AI assistant (Ctrl+Shift+A)" aria-label="AI assistant (Ctrl+Shift+A)"
            onClick={() => useStore.setState({ showAgent: !st.showAgent })}
          >
            <Bot size={17} />
          </button>
        )}
      </div>
    </div>
  )
}
