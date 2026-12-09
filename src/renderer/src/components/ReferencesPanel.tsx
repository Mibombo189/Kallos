// Bibliography entries of the project (.bib files and \bibitem): search them, click one to cite it.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { listFiles, merged, type BibBrief } from '../editor/projectIndex'
import { getOpenText } from '../editor/models'
import { api } from '../api'
import { openFile } from '../project'
import { getState, useStore } from '../store'
import { getEditor } from './Editor'
import { useMenu, type MenuEntry } from './ui'

/** Open the .bib file that defines `key` at its entry line. */
async function openBibEntry(key: string): Promise<void> {
  const tree = getState().tree
  const bibs = tree ? listFiles(tree, (p) => /\.bib$/i.test(p)) : []
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const f of bibs) {
    const text = getOpenText(f) ?? (await api.fs.read(f).catch(() => ''))
    const m = new RegExp(`@\\w+\\s*[{(]\\s*${esc}\\s*,`).exec(text)
    if (m) return openFile(f, text.slice(0, m.index).split('\n').length)
  }
  getState().toast(`No .bib file in the project defines "${key}" (it may be a \\bibitem).`)
}

/** Lower case without accents, so "muller" finds "Müller". */
const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** The cite command the document already uses most (\citep, \parencite, ...), else \cite. */
function citeCommand(text: string): string {
  const n = new Map<string, number>()
  for (const m of text.matchAll(/\\([A-Za-z]*cite[A-Za-z]*)\*?(?:\[[^\]]*\])*\{/g)) n.set(m[1], (n.get(m[1]) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'cite'
}

/** Insert \cite{key} at the cursor, or add the key to the \cite{...} the cursor is in. */
export function insertCitation(key: string): void {
  const ed = getEditor()
  const model = ed?.getModel()
  const sel = ed?.getSelection()
  if (!ed || !model || !sel) return getState().toast('Open a .tex file to insert a citation.')
  const line = model.getLineContent(sel.startLineNumber)
  const before = line.slice(0, sel.startColumn - 1)
  const after = line.slice(sel.startColumn - 1)
  const inCite = /\\[A-Za-z]*cite[A-Za-z]*\*?(?:\[[^\]]*\])*\{[^}]*$/.test(before) && /^[^{]*\}/.test(after)
  const prev = before.trimEnd().slice(-1)
  const text = inCite ? (prev === '{' || prev === ',' ? '' : ', ') + key : `\\${citeCommand(model.getValue())}{${key}}`
  ed.executeEdits('insert-citation', [{ range: sel, text, forceMoveMarkers: true }])
  ed.focus()
}

export function ReferencesPanel(): ReactNode {
  const root = useStore((s) => s.projectRoot)
  const version = useStore((s) => s.outlineVersion)
  const [q, setQ] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const [menu, openMenu] = useMenu()
  const refMenu = (key: string): MenuEntry[] => [
    { label: 'Insert citation', action: () => insertCitation(key) },
    { label: 'Copy key', action: () => void navigator.clipboard.writeText(key).then(() => getState().toast('Copied the key.', 'success')) },
    { separator: true },
    { label: 'Open entry in the .bib file', action: () => void openBibEntry(key) }
  ]

  useEffect(() => {
    const focus = (): void => {
      input.current?.focus()
      input.current?.select()
    }
    focus()
    window.addEventListener('kallos:focus-references', focus)
    return () => window.removeEventListener('kallos:focus-references', focus)
  }, [])

  // eslint-disable-next-line react-hooks/exhaustive-deps -- version/root say when the index changed
  const entries = useMemo(() => merged().bibEntries, [version, root])
  const shown = useMemo(() => {
    const words = fold(q).split(/\s+/).filter(Boolean)
    if (!words.length) return entries
    return entries.filter((e) => {
      const hay = fold(`${e.key} ${e.authors} ${e.title} ${e.year}`)
      return words.every((w) => hay.includes(w))
    })
  }, [entries, q])

  if (!root) return <div className="empty-note">Open a project to see its references.</div>
  return (
    <div className="search-panel">
      <div className="search-box">
        <input
          ref={input}
          placeholder="Search key, author, title, year"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && shown[0] && insertCitation(shown[0].key)}
        />
      </div>
      <div className="search-info">
        {entries.length === 0
          ? 'No entries yet. Add a .bib file to the project (or \\bibitem entries).'
          : q && !shown.length
            ? 'No matches.'
            : `${shown.length} of ${entries.length} · click one to cite it`}
      </div>
      <div className="search-results">
        {shown.map((e) => (
          <RefItem key={e.key} e={e} onMenu={(ev) => openMenu(ev, refMenu(e.key))} />
        ))}
      </div>
      {menu}
    </div>
  )
}

function RefItem({ e, onMenu }: { e: BibBrief; onMenu: (ev: React.MouseEvent) => void }): ReactNode {
  return (
    <button className="ref-item" title={[e.title, e.authors, e.type].filter(Boolean).join('\n')} onClick={() => insertCitation(e.key)} onContextMenu={onMenu}>
      <span className="ref-top">
        <span className="ref-key">{e.key}</span>
        {e.year && <span className="ref-year">{e.year}</span>}
      </span>
      {e.title && <span className="ref-title">{e.title}</span>}
      {e.short && <span className="ref-auth">{e.short}</span>}
    </button>
  )
}
