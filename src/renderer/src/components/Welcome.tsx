import { BookOpen, FolderOpen, FolderPlus, Users, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { api } from '../api'
import { openFile, openFolder, pruneRecentFolders, setRootFile, updateSettings } from '../project'
import { getState, useStore } from '../store'
import { TEMPLATES, validateProjectName } from '../templates'
import { basename, dirname, join } from '../util/paths'
import logoUrl from '../assets/kallos-logo.svg'
import { PopupMenu, type MenuEntry } from './ui'

const useNewProject = create<{ open: boolean }>(() => ({ open: false }))

export function showNewProject(): void {
  useNewProject.setState({ open: true })
}

/** LaTeX-escape a project name for use in \title{}. */
function latexEscape(s: string): string {
  return s.replace(/[\\{}]/g, '').replace(/([&%$#_])/g, '\\$1')
}

async function createProject(parent: string, name: string, templateId: string): Promise<string | null> {
  const t = TEMPLATES.find((x) => x.id === templateId) ?? TEMPLATES[0]
  const folder = join(parent, name)
  if (await api.fs.exists(folder)) {
    const tree = await api.fs.tree(folder)
    if (tree.children?.length) throw new Error(`A folder named "${name}" already exists there and is not empty.`)
  } else {
    await api.fs.mkdir(folder)
  }
  const main = join(folder, `${name}.tex`)
  await api.fs.write(main, t.main.replace(/%TITLE%/g, latexEscape(name)))
  for (const [rel, content] of Object.entries(t.extra ?? {})) await api.fs.write(join(folder, rel), content)
  return main
}

export function NewProjectDialog(): ReactNode {
  const open = useNewProject((s) => s.open)
  const settings = useStore((s) => s.settings)
  const [name, setName] = useState('')
  const [parent, setParent] = useState('')
  const [template, setTemplate] = useState('article')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setName('')
    setError(null)
    void (async () => {
      const info = await api.app.info()
      setParent(getState().settings.lastProjectParent || info.documents)
    })()
    setTimeout(() => input.current?.focus(), 30)
  }, [open])

  if (!open) return null
  const close = (): void => useNewProject.setState({ open: false })
  const nameError = name ? validateProjectName(name) : null
  const trimmed = name.trim()

  const browse = async (): Promise<void> => {
    const p = await api.dialog.openFolder()
    if (p) setParent(p)
  }

  const create = async (): Promise<void> => {
    const err = validateProjectName(name)
    if (err) return setError(err)
    if (!parent) return setError('Choose a location.')
    setBusy(true)
    setError(null)
    try {
      const main = await createProject(parent, trimmed, template)
      if (!main) return
      await updateSettings({ lastProjectParent: parent })
      close()
      await openFolder(join(parent, trimmed))
      await setRootFile(main)
      await openFile(main)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal new-project" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn modal-close" title="Close" aria-label="Close" onClick={close}>
          <X size={16} />
        </button>
        <h3>New project</h3>
        <div className="field">
          <label>Project name</label>
          <input
            ref={input}
            value={name}
            placeholder="e.g. Lab Report"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void create()
              if (e.key === 'Escape') close()
            }}
          />
        </div>
        <div className="field">
          <label>Location</label>
          <div style={{ display: 'flex', gap: 6 }}>
            <input style={{ flex: 1 }} value={parent} onChange={(e) => setParent(e.target.value)} />
            <button className="btn" onClick={() => void browse()}>
              Browse…
            </button>
          </div>
        </div>
        <div className="np-preview">
          {trimmed && !nameError ? (
            <>
              Creates <code>{join(parent || '…', trimmed)}</code> containing <code>{trimmed}.tex</code>; the PDF will be{' '}
              <code>{trimmed}.pdf</code>.
            </>
          ) : (
            <span className={nameError ? 'err' : undefined}>{nameError ?? 'A folder with this name is created inside the location.'}</span>
          )}
        </div>
        <div className="np-templates">
          {TEMPLATES.map((t) => (
            <button key={t.id} className={`welcome-card ${template === t.id ? 'selected' : ''}`} onClick={() => setTemplate(t.id)} onDoubleClick={() => void create()}>
              <b>{t.name}</b>
              <small>{t.description}</small>
            </button>
          ))}
        </div>
        {error && <div className="agent-err" style={{ marginTop: 12 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !trimmed || !!nameError} onClick={() => void create()}>
            <FolderPlus size={14} /> {busy ? 'Creating…' : 'Create project'}
          </button>
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 10 }}>
          Default location: {settings.lastProjectParent ? 'the last one you used' : 'your Documents folder'}.
        </div>
      </div>
    </div>
  )
}

/** Deletes a recent project's folder for good, after the main process's safety check and a confirmation. */
async function deleteProject(folder: string): Promise<void> {
  const st = getState()
  const name = basename(folder)
  try {
    const info = await api.fs.projectDeleteInfo(folder)
    if (info.blocked) return st.toast(`Kallos will not delete ${folder}. ${info.blocked}`, 'error')
    const ok = await api.dialog.confirm(
      `Delete the project "${name}" permanently?`,
      `${folder}

This deletes the folder and the ${info.files} file(s) in it. This cannot be undone.`,
      'Delete project'
    )
    if (!ok) return
    await api.fs.deleteProject(folder)
    await pruneRecentFolders()
    st.toast(`Deleted the project ${name}.`, 'success')
  } catch (e) {
    st.toast(`Could not delete ${name}: ${String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 'error')
  }
}

export function Welcome(): ReactNode {
  const recent = useStore((s) => s.settings.recentFolders)
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null)
  const showMenu = (e: React.MouseEvent, items: MenuEntry[]): void => {
    e.preventDefault()
    e.stopPropagation()
    setMenu({ x: e.clientX, y: e.clientY, items })
  }
  const projectMenu = (e: React.MouseEvent, f: string): void =>
    showMenu(e, [
      { label: 'Open', action: () => void openFolder(f) },
      { label: 'Reveal in File Explorer', action: () => void api.fs.reveal(f) },
      { label: 'Copy path', action: () => void navigator.clipboard.writeText(f) },
      { separator: true },
      { label: 'Remove from list', action: () => void updateSettings({ recentFolders: recent.filter((x) => x !== f) }) },
      { label: 'Delete project…', action: () => void deleteProject(f) }
    ])
  const homeMenu = (e: React.MouseEvent): void =>
    showMenu(e, [
      { label: 'New project…', action: () => showNewProject() },
      { label: 'Open folder…', action: () => void openFolder() },
      { label: 'Join shared project…', action: () => useStore.setState({ showJoin: {} }) }
    ])
  return (
    <div className="welcome" onContextMenu={homeMenu}>
      <aside className="welcome-recent" aria-label="Recent projects">
        <div className="panel-header">Recent projects</div>
        {recent.length ? (
          recent.map((f) => (
            <div key={f} className="recent-item" onContextMenu={(e) => projectMenu(e, f)}>
              <button className="recent-open" title={f} onClick={() => void openFolder(f)}>
                <BookOpen size={15} />
                <span className="recent-text">
                  <b>{basename(f)}</b>
                  <small>{dirname(f)}</small>
                </span>
              </button>
              <button
                className="icon-btn recent-x"
                title="Remove from this list (the folder is not touched)"
                aria-label={`Remove ${basename(f)} from recent projects`}
                onClick={() => void updateSettings({ recentFolders: recent.filter((x) => x !== f) })}
              >
                <X size={13} />
              </button>
            </div>
          ))
        ) : (
          <div className="recent-empty">Projects you open appear here.</div>
        )}
      </aside>
      <div className="welcome-main">
        <div className="welcome-inner">
          <div className="welcome-hero">
            <img className="welcome-logo" src={logoUrl} alt="" draggable={false} />
            <h1>Kallos</h1>
          </div>
          <div className="tag">A modern LaTeX editor with error-tolerant builds, package-aware completion, live collaboration and an optional AI assistant.</div>
          <div className="welcome-actions">
            <button className="welcome-card" onClick={() => showNewProject()}>
              <FolderPlus size={20} color="var(--purple)" />
              <b>New project</b>
              <small>Name it, pick a template: Kallos creates the folder and the .tex file.</small>
            </button>
            <button className="welcome-card" onClick={() => void openFolder()}>
              <FolderOpen size={20} color="var(--accent)" />
              <b>Open folder</b>
              <small>Work on an existing LaTeX project.</small>
            </button>
            <button className="welcome-card" onClick={() => useStore.setState({ showJoin: {} })}>
              <Users size={20} color="var(--ok)" />
              <b>Join shared project</b>
              <small>Paste the link from an invitation, or reopen a project shared with you.</small>
            </button>
          </div>
        </div>
      </div>
      {menu && <PopupMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  )
}
