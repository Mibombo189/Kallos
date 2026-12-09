import {
  BookMarked,
  ChevronDown,
  ChevronRight,
  File,
  FileCode,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  Star
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { FileNode } from '@shared/types'
import { api } from '../api'
import { openFile, projectRelative, refreshTree, setRootFile } from '../project'
import { getState, useStore } from '../store'
import { basename, dirname, extname, isInside, join, samePath } from '../util/paths'
import { PopupMenu, type MenuEntry } from './ui'
import { askText } from './Prompt'
import { createFile, deletePath, makeDir, renamePath } from '../collab/fsops'
import { dragOut, droppedPaths, importFilesDialog, importFoldersDialog, importInto, isFileDrag } from '../importFiles'

const AUX = /\.(aux|log|synctex\.gz|synctex|fls|fdb_latexmk|out|toc|bbl|blg|bcf|run\.xml|nav|snm|xdv|lof|lot|idx|ilg|ind|glo|gls|glg|ist|vrb|dvi)$/i

export function FileIcon({ name }: { name: string }): ReactNode {
  const ext = extname(name)
  const s = 14
  if (ext === '.tex' || ext === '.ltx') return <FileText size={s} color="var(--accent)" style={{ flex: 'none' }} />
  if (ext === '.bib') return <BookMarked size={s} color="var(--warn)" style={{ flex: 'none' }} />
  if (ext === '.sty' || ext === '.cls' || ext === '.tikz' || ext === '.lua') return <FileCode size={s} color="var(--purple)" style={{ flex: 'none' }} />
  if (/\.(png|apng|jpe?g|jpe|jfif|gif|bmp|webp|avif|svg|ico|tiff?|eps|ps|pdf)$/i.test(name)) return <FileImage size={s} color="var(--ok)" style={{ flex: 'none' }} />
  return <File size={s} color="var(--text-dim)" style={{ flex: 'none' }} />
}

const has = (set: Set<string>, p: string): boolean => [...set].some((x) => samePath(x, p))
/** Drop items that sit inside another item of the list (deleting or copying the folder covers them). */
const topLevel = (paths: string[]): string[] => paths.filter((p) => !paths.some((q) => q !== p && isInside(p, q)))

interface Dnd {
  target: string | null
  over: (e: React.DragEvent, dir: string) => void
  drop: (e: React.DragEvent, dir: string) => void
}

function Row({
  node,
  depth,
  expanded,
  toggle,
  onMenu,
  renaming,
  finishRename,
  dnd,
  picked,
  click,
  dragStart,
  onKey
}: {
  node: FileNode
  depth: number
  expanded: Set<string>
  toggle: (p: string) => void
  onMenu: (e: React.MouseEvent, n: FileNode) => void
  renaming: string | null
  finishRename: (n: FileNode, name: string | null) => void
  dnd: Dnd
  picked: Set<string>
  click: (e: React.MouseEvent, n: FileNode) => void
  dragStart: (n: FileNode) => void
  onKey: (e: React.KeyboardEvent, n: FileNode) => void
}): ReactNode {
  const active = useStore((s) => s.activeTab)
  const root = useStore((s) => s.rootFile)
  const hideAux = useStore((s) => s.settings.hideAuxFiles)
  const isOpen = expanded.has(node.path)
  const pad = 8 + depth * 14
  if (node.type === 'file' && hideAux && AUX.test(node.name)) return null
  return (
    <>
      <div
        className={`tree-row ${(picked.size ? has(picked, node.path) : samePath(active, node.path)) ? 'selected' : ''} ${node.type === 'dir' && samePath(dnd.target, node.path) ? 'drop-target' : ''}`}
        style={{ paddingLeft: pad }}
        draggable={renaming !== node.path}
        onDragStart={(e) => {
          e.preventDefault()
          dragStart(node)
        }}
        onDragOver={(e) => dnd.over(e, node.type === 'dir' ? node.path : dirname(node.path))}
        onDrop={(e) => dnd.drop(e, node.type === 'dir' ? node.path : dirname(node.path))}
        onClick={(e) => click(e, node)}
        onContextMenu={(e) => onMenu(e, node)}
        onKeyDown={(e) => e.target === e.currentTarget && onKey(e, node)}
        tabIndex={0}
        role="treeitem"
        aria-expanded={node.type === 'dir' ? isOpen : undefined}
        title={node.path}
      >
        {node.type === 'dir' ? (
          <>
            <span className="chev">{isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
            {isOpen ? <FolderOpen size={14} color="var(--warn)" /> : <Folder size={14} color="var(--warn)" />}
          </>
        ) : (
          <>
            <span className="chev" />
            <FileIcon name={node.name} />
          </>
        )}
        {renaming === node.path ? (
          <input
            autoFocus
            defaultValue={node.name}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') finishRename(node, (e.target as HTMLInputElement).value)
              if (e.key === 'Escape') finishRename(node, null)
            }}
            onBlur={(e) => finishRename(node, e.target.value)}
          />
        ) : (
          <span className={`name ${node.type === 'file' && AUX.test(node.name) ? 'muted' : ''}`}>{node.name}</span>
        )}
        {samePath(root, node.path) && (
          <span className="badge" title="Main document">
            <Star size={11} fill="currentColor" />
          </span>
        )}
      </div>
      {node.type === 'dir' &&
        isOpen &&
        node.children?.map((c) => (
          <Row key={c.path} node={c} depth={depth + 1} expanded={expanded} toggle={toggle} onMenu={onMenu} renaming={renaming} finishRename={finishRename} dnd={dnd} picked={picked} click={click} dragStart={dragStart} onKey={onKey} />
        ))}
    </>
  )
}

export function FileTree(): ReactNode {
  const tree = useStore((s) => s.tree)
  const active = useStore((s) => s.activeTab)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  // Ctrl+click selection (empty: the open file is the selection, as before).
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const dropTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Expand the folder that just received imported files.
  useEffect(() => {
    const h = (e: Event): void => {
      const dir = (e as CustomEvent<string>).detail
      if (dir) setExpanded((x) => new Set([...x, dir]))
    }
    window.addEventListener('texide:reveal', h)
    return () => window.removeEventListener('texide:reveal', h)
  }, [])

  if (!tree) return <div className="empty-note">No folder open.</div>

  const dnd: Dnd = {
    target: dropTarget,
    over: (e, dir) => {
      if (!isFileDrag(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move'
      if (!samePath(dropTarget, dir)) setDropTarget(dir)
      // Same safety net as the window overlay: no dragover for a second = the drag ended.
      if (dropTimer.current) clearTimeout(dropTimer.current)
      dropTimer.current = setTimeout(() => setDropTarget(null), 1000)
    },
    drop: (e, dir) => {
      if (!isFileDrag(e.dataTransfer)) return
      e.preventDefault()
      e.stopPropagation()
      setDropTarget(null)
      void importInto(droppedPaths(e.dataTransfer), dir, e.ctrlKey ? 'copy' : 'move')
    }
  }

  const toggle = (p: string): void => {
    const n = new Set(expanded)
    if (n.has(p)) n.delete(p)
    else n.add(p)
    setExpanded(n)
  }

  const click = (e: React.MouseEvent, n: FileNode): void => {
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(picked)
      // Start from the open file, as File Explorer starts from the selected item.
      if (!next.size && active && !samePath(active, n.path) && isInside(active, tree.path)) next.add(active)
      const hit = [...next].find((x) => samePath(x, n.path))
      if (hit) next.delete(hit)
      else next.add(n.path)
      return setPicked(next)
    }
    if (picked.size) setPicked(new Set())
    if (n.type === 'dir') toggle(n.path)
    else void openFile(n.path)
  }

  const dragStart = (n: FileNode): void => dragOut(picked.size > 1 && has(picked, n.path) ? topLevel([...picked]) : [n.path])

  const removeItems = async (paths: string[]): Promise<void> => {
    const items = topLevel(paths)
    const guest = getState().collab?.role === 'guest'
    const names = items.map((p) => basename(p))
    const what = items.length === 1 ? `"${names[0]}"` : `${items.length} items`
    const list = items.length > 1 ? names.slice(0, 10).join('\n') + (names.length > 10 ? `\n… and ${names.length - 10} more` : '') + '\n\n' : ''
    const ok = await api.dialog.confirm(
      guest ? `Delete ${what} from the shared project?` : `Delete ${what} permanently?`,
      list + (guest ? "The owner's Kallos moves deleted items to their Recycle Bin." : 'This cannot be undone.'),
      'Delete'
    )
    if (!ok) return
    const errors: string[] = []
    for (const p of items) {
      try {
        await deletePath(p)
      } catch (e) {
        errors.push(`${basename(p)}: ${(e as Error).message}`)
      }
    }
    setPicked(new Set())
    await refreshTree()
    if (errors.length) getState().toast(`Could not delete ${errors.join('; ')}`, 'error')
  }

  const create = async (dir: string, folder: boolean): Promise<void> => {
    const name = await askText(folder ? 'New folder name:' : 'New file name:', folder ? 'figures' : 'section.tex')
    if (!name) return
    const p = join(dir, name)
    try {
      if (folder) await makeDir(p)
      else await createFile(p)
      await refreshTree()
      setExpanded(new Set([...expanded, dir]))
      if (!folder) await openFile(p)
    } catch (e) {
      getState().toast((e as Error).message, 'error')
    }
  }

  const finishRename = async (n: FileNode, name: string | null): Promise<void> => {
    setRenaming(null)
    if (!name || name === n.name) return
    try {
      await renamePath(n.path, join(dirname(n.path), name))
      await refreshTree()
    } catch (e) {
      getState().toast((e as Error).message, 'error')
    }
  }

  const onMenu = (e: React.MouseEvent, n: FileNode): void => {
    e.preventDefault()
    e.stopPropagation()
    if (picked.size > 1 && has(picked, n.path)) {
      const paths = [...picked]
      setMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          { label: `Delete ${topLevel(paths).length} items…`, action: () => void removeItems(paths) },
          { label: 'Copy paths', action: () => void navigator.clipboard.writeText(paths.join('\n')) }
        ]
      })
      return
    }
    if (picked.size) setPicked(new Set())
    const dir = n.type === 'dir' ? n.path : dirname(n.path)
    const items: MenuEntry[] = [
      { label: 'New file…', action: () => void create(dir, false) },
      { label: 'New folder…', action: () => void create(dir, true) },
      { label: 'Import files here…', action: () => void importFilesDialog(dir) },
      { label: 'Import folder here…', action: () => void importFoldersDialog(dir) },
      { separator: true }
    ]
    if (n.type === 'file' && extname(n.path) === '.tex') items.push({ label: 'Set as main document', action: () => void setRootFile(n.path) })
    if (n.path !== tree.path) {
      items.push({ label: 'Rename', shortcut: 'F2', action: () => setRenaming(n.path) })
      items.push({ label: 'Delete…', shortcut: 'Delete', action: () => void removeItems([n.path]) })
    }
    items.push({ separator: true })
    items.push({ label: 'Reveal in File Explorer', action: () => void api.fs.reveal(n.path) })
    items.push({ label: 'Copy path', action: () => void navigator.clipboard.writeText(n.path) })
    items.push({ label: 'Copy relative path', action: () => void navigator.clipboard.writeText(projectRelative(n.path)) })
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  const onKey = (e: React.KeyboardEvent, n: FileNode): void => {
    const top = n.path === tree.path
    if (e.key === 'Enter') {
      e.preventDefault()
      if (n.type === 'dir') toggle(n.path)
      else void openFile(n.path)
    } else if (e.key === 'F2' && !top) {
      e.preventDefault()
      setRenaming(n.path)
    } else if (e.key === 'Delete' && !top) {
      e.preventDefault()
      void removeItems(picked.size > 1 && has(picked, n.path) ? [...picked] : [n.path])
    }
  }

  return (
    <div
      className={`ide-tree ${samePath(dropTarget, tree.path) ? 'drop-target' : ''}`}
      onContextMenu={(e) => onMenu(e, tree)}
      onClick={(e) => e.target === e.currentTarget && picked.size > 0 && setPicked(new Set())}
      onDragOver={(e) => dnd.over(e, tree.path)}
      onDragLeave={(e) => {
        if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropTarget(null)
      }}
      onDrop={(e) => dnd.drop(e, tree.path)}
    >
      {tree.children?.map((c) => (
        <Row key={c.path} node={c} depth={0} expanded={expanded} toggle={toggle} onMenu={onMenu} renaming={renaming} finishRename={(n, v) => void finishRename(n, v)} dnd={dnd} picked={picked} click={click} dragStart={dragStart} onKey={onKey} />
      ))}
      {!tree.children?.length && <div className="empty-note">Empty folder. Drop files here or use + to add some.</div>}
      {menu && <PopupMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  )
}
