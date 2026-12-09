import { FilePlus, FileUp, FolderPlus, FolderUp, Plus, RefreshCw, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { api } from '../api'
import { getOpenText } from '../editor/models'
import { maskCommentsLight, outlineOf, type OutlineItem } from '../editor/text'
import { newFile, openFile, refreshTree } from '../project'
import { useStore } from '../store'
import { dirname, extname, join, samePath } from '../util/paths'
import { FileTree } from './FileTree'
import { askText } from './Prompt'
import { PopupMenu, useMenu, type MenuEntry } from './ui'
import { insertAtCursor } from './Editor'
import { importFilesDialog, importFoldersDialog } from '../importFiles'
import { makeDir } from '../collab/fsops'
import { PeoplePanel } from './PeoplePanel'
import { SearchPanel } from './SearchPanel'
import { ReferencesPanel } from './ReferencesPanel'

const KIND_LABEL: Record<OutlineItem['kind'], string> = {
  part: 'part',
  chapter: 'chap',
  section: 'sec',
  subsection: 'sub',
  subsubsection: 'sub²',
  paragraph: 'par',
  frame: 'frame',
  figure: 'fig',
  table: 'tab',
  label: 'label',
  todo: 'todo',
  input: 'file'
}

async function readAny(p: string): Promise<string | null> {
  const open = getOpenText(p)
  if (open !== undefined) return open
  try {
    return await api.fs.read(p)
  } catch {
    return null
  }
}

/** Outline across \input/\include, starting at the main document. */
type Row = OutlineItem & { depth: number; label?: string }

/** The first \label after each item and before the next one in the same file. */
function attachLabels(items: Row[], text: string): void {
  const t = maskCommentsLight(text)
  const labels: { name: string; line: number }[] = []
  let line = 1
  let at = 0
  for (const m of t.matchAll(/\\label\s*\{([^}]+)\}/g)) {
    for (; at < m.index; at++) if (t.charCodeAt(at) === 10) line++
    labels.push({ name: m[1].trim(), line })
  }
  items.forEach((it, i) => {
    const end = items[i + 1]?.line ?? Infinity
    it.label = labels.find((l) => l.line >= it.line && l.line < end)?.name
  })
}

async function buildOutline(root: string): Promise<Row[]> {
  const out: Row[] = []
  const seen = new Set<string>()
  const baseDir = dirname(root)
  const visit = async (file: string, depth: number): Promise<void> => {
    if (seen.has(file.toLowerCase()) || depth > 6) return
    seen.add(file.toLowerCase())
    const text = await readAny(file)
    if (text === null) return
    const mine: Row[] = outlineOf(file, text).map((it) => ({ ...it, depth: 0 }))
    attachLabels(mine, text)
    for (const it of mine) {
      if (it.kind === 'input') {
        let p = join(baseDir, it.title)
        if (!extname(p)) p += '.tex'
        out.push({ ...it, depth: 0 })
        await visit(p, depth + 1)
      } else out.push({ ...it, depth: 0 })
    }
  }
  await visit(root, 0)
  // Indent by section level.
  let level = 0
  for (const it of out) {
    if (it.level <= 6) {
      level = it.level
      it.depth = Math.max(0, it.level - 1)
    } else it.depth = level
  }
  return out
}

function Outline(): ReactNode {
  const root = useStore((s) => s.rootFile)
  const active = useStore((s) => s.activeTab)
  const version = useStore((s) => s.outlineVersion)
  const cursor = useStore((s) => s.cursor)
  const [items, setItems] = useState<Row[]>([])
  const [menu, openMenu] = useMenu()
  const [filter, setFilter] = useState('')
  const start = root ?? active
  useEffect(() => {
    if (!start) return
    let cancelled = false
    const t = setTimeout(() => {
      void buildOutline(start).then((r) => !cancelled && setItems(r))
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [start, version])
  const shown = useMemo(
    () => items.filter((i) => !filter || i.title.toLowerCase().includes(filter.toLowerCase()) || i.kind.includes(filter.toLowerCase())),
    [items, filter]
  )
  // Highlight the section that contains the cursor.
  const currentIdx = useMemo(() => {
    let idx = -1
    shown.forEach((it, i) => {
      if (samePath(it.file, active) && it.line <= cursor.line && it.level <= 6) idx = i
    })
    return idx
  }, [shown, active, cursor.line])
  if (!start) return <div className="empty-note">Open a .tex file to see its structure.</div>
  return (
    <>
      <input className="filter-input" placeholder="Filter sections, figures, todos…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="ide-tree">
        {shown.length === 0 && <div className="empty-note">No sections yet.</div>}
        {shown.map((it, i) => (
          <div
            key={i}
            className="outline-row"
            tabIndex={0}
            style={{ paddingLeft: 10 + it.depth * 12, background: i === currentIdx ? 'var(--accent-soft)' : undefined }}
            onClick={() => void openFile(it.file, it.line)}
            onKeyDown={(e) => e.key === 'Enter' && void openFile(it.file, it.line)}
            onContextMenu={(e) =>
              openMenu(e, [
                { label: 'Go to', action: () => void openFile(it.file, it.line) },
                { separator: true },
                { label: it.label ? `Copy label "${it.label}"` : 'Copy label (none)', disabled: !it.label, action: () => void copyLabel(it.label!) },
                { label: 'Insert \\ref{…} at cursor', disabled: !it.label, action: () => insertAtCursor(`\\ref{${it.label}}`) }
              ])
            }
            title={`${it.file}:${it.line}`}
          >
            <span className="kind" style={{ color: it.kind === 'todo' ? 'var(--warn)' : undefined }}>
              {KIND_LABEL[it.kind]}
            </span>
            <span className="t" style={{ fontWeight: it.level <= 2 ? 600 : undefined }}>
              {it.title || <i style={{ color: 'var(--text-faint)' }}>untitled</i>}
            </span>
          </div>
        ))}
      </div>
      {menu}
    </>
  )
}

async function copyLabel(label: string): Promise<void> {
  await navigator.clipboard.writeText(label)
  useStore.getState().toast('Copied the label.', 'success')
}

export function Sidebar(): ReactNode {
  const view = useStore((s) => s.sidebarView)
  const width = useStore((s) => s.sizes.sidebar)
  const root = useStore((s) => s.projectRoot)
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null)
  const addItems: MenuEntry[] = root
    ? [
        { label: 'New file…', icon: <FilePlus size={14} />, action: () => void newFile() },
        {
          label: 'New folder…',
          icon: <FolderPlus size={14} />,
          action: async () => {
            const n = await askText('New folder name:', 'figures')
            if (n) {
              try {
                await makeDir(join(root, n))
                await refreshTree()
              } catch (e) {
                useStore.getState().toast((e as Error).message, 'error')
              }
            }
          }
        },
        { separator: true },
        { label: 'Import files…', icon: <FileUp size={14} />, action: () => void importFilesDialog() },
        { label: 'Import folder…', icon: <FolderUp size={14} />, action: () => void importFoldersDialog() }
      ]
    : []
  return (
    <div className="sidebar" style={{ width }}>
      <div className="panel-header">
        <span>{view === 'files' ? 'Explorer' : view === 'people' ? 'Collaboration' : view === 'search' ? 'Search' : view === 'references' ? 'References' : 'Structure'}</span>
        <span className="grow" />
        {view === 'files' && root && (
          <>
            <button
              className={`icon-btn small ${addMenu ? 'active' : ''}`}
              title="New or import files and folders (or drag them here from File Explorer)" aria-label="New or import files and folders (or drag them here from File Explorer)"
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                setAddMenu(addMenu ? null : { x: r.left, y: r.bottom + 2 })
              }}
            >
              <Plus size={15} />
            </button>
            <button className="icon-btn small" title="Refresh" aria-label="Refresh" onClick={() => void refreshTree()}>
              <RefreshCw size={13} />
            </button>
          </>
        )}
        <button className="icon-btn small" title="Hide sidebar (Ctrl+Alt+B)" aria-label="Hide sidebar (Ctrl+Alt+B)" onClick={() => useStore.setState({ showSidebar: false })}>
          <X size={14} />
        </button>
      </div>
      {view === 'files' ? <FileTree /> : view === 'people' ? <PeoplePanel /> : view === 'search' ? <SearchPanel /> : view === 'references' ? <ReferencesPanel /> : <Outline />}
      {addMenu && <PopupMenu x={addMenu.x} y={addMenu.y} items={addItems} onClose={() => setAddMenu(null)} />}
    </div>
  )
}
