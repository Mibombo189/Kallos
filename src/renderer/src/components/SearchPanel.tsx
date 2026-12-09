// Find in all project files (Ctrl+Shift+F). Ctrl+F searches the open file.

import { CaseSensitive, ChevronDown, ChevronRight, Regex, WholeWord } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '../api'
import { getEditor } from './Editor'
import { openFile, projectRelative } from '../project'
import { getState, useStore } from '../store'
import { FileIcon } from './FileTree'
import { ensureModel, getOpenText, isDirty } from '../editor/models'
import { askText } from './Prompt'
import { useMenu } from './ui'

type Hit = { file: string; line: number; col: number; len: number; text: string }

export function SearchPanel(): ReactNode {
  const root = useStore((s) => s.projectRoot)
  const [q, setQ] = useState('')
  const [regex, setRegex] = useState(false)
  const [cs, setCs] = useState(false)
  const [ww, setWw] = useState(false)
  const [hits, setHits] = useState<Hit[]>([])
  const [info, setInfo] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const input = useRef<HTMLInputElement>(null)
  const [menu, openMenu] = useMenu()
  const [rerun, setRerun] = useState(0)

  useEffect(() => {
    const focus = (): void => {
      input.current?.focus()
      input.current?.select()
    }
    focus()
    window.addEventListener('texide:focus-search', focus)
    return () => window.removeEventListener('texide:focus-search', focus)
  }, [])

  useEffect(() => {
    if (!root || !q) {
      setHits([])
      setInfo('')
      return
    }
    let live = true
    const t = setTimeout(async () => {
      const unsaved: Record<string, string> = {}
      for (const t of getState().tabs) {
        const text = isDirty(t.path) ? getOpenText(t.path) : undefined
        if (text !== undefined) unsaved[t.path] = text
      }
      const r = await api.fs.search(root, q, { regex, caseSensitive: cs, wholeWord: ww, unsaved })
      if (!live) return
      setHits(r.hits)
      const files = new Set(r.hits.map((h) => h.file)).size
      setInfo(r.error ? `Invalid expression: ${r.error}` : r.hits.length ? `${r.hits.length}${r.truncated ? '+' : ''} result(s) in ${files} file(s)` : 'No results')
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [root, q, regex, cs, ww, rerun])

  const groups = useMemo(() => {
    const m = new Map<string, Hit[]>()
    for (const h of hits) m.set(h.file, [...(m.get(h.file) ?? []), h])
    return [...m]
  }, [hits])

  const open = async (h: Hit): Promise<void> => {
    await openFile(h.file, h.line, h.col)
    // Select the match.
    setTimeout(() => {
      const ed = getEditor()
      if (ed) {
        ed.setSelection({ startLineNumber: h.line, startColumn: h.col, endLineNumber: h.line, endColumn: h.col + h.len })
        ed.revealLineInCenter(h.line)
      }
    }, 60)
  }

  /** Replace one match in its file's buffer (not saved), after checking the text is still there. */
  const replaceOne = async (h: Hit): Promise<void> => {
    const found = h.text.slice(h.col - 1, h.col - 1 + h.len)
    const by = await askText(`Replace "${found}" on line ${h.line} with:`, found)
    if (by === null) return
    const model = await ensureModel(h.file)
    const range = { startLineNumber: h.line, startColumn: h.col, endLineNumber: h.line, endColumn: h.col + h.len }
    if (model.getValueInRange(range) !== found) {
      getState().toast('That line changed since the search. Search again.', 'error')
      return setRerun((n) => n + 1)
    }
    model.pushEditOperations([], [{ range, text: by }], () => null)
    await open({ ...h, len: by.length })
    setRerun((n) => n + 1)
  }

  if (!root) return <div className="empty-note">Open a project to search it.</div>
  return (
    <div className="search-panel">
      <div className="search-box">
        <input ref={input} placeholder="Search in all files" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && hits[0] && void open(hits[0])} />
        <button className={`icon-btn small ${cs ? 'active' : ''}`} title="Match case" aria-label="Match case" onClick={() => setCs(!cs)}>
          <CaseSensitive size={15} />
        </button>
        <button className={`icon-btn small ${ww ? 'active' : ''}`} title="Whole word" aria-label="Whole word" onClick={() => setWw(!ww)}>
          <WholeWord size={15} />
        </button>
        <button className={`icon-btn small ${regex ? 'active' : ''}`} title="Regular expression" aria-label="Regular expression" onClick={() => setRegex(!regex)}>
          <Regex size={15} />
        </button>
      </div>
      {info && <div className="search-info">{info}</div>}
      <div className="search-results">
        {groups.map(([file, list]) => {
          const isCollapsed = collapsed.has(file)
          return (
            <div key={file}>
              <div
                className="search-file"
                onClick={() => {
                  const n = new Set(collapsed)
                  if (isCollapsed) n.delete(file)
                  else n.add(file)
                  setCollapsed(n)
                }}
              >
                {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                <FileIcon name={file} />
                <span className="name">{projectRelative(file)}</span>
                <span className="ide-count">{list.length}</span>
              </div>
              {!isCollapsed &&
                list.map((h, i) => {
                  const start = Math.max(0, h.col - 1 - 30)
                  return (
                    <div
                      key={i}
                      className="search-hit"
                      tabIndex={0}
                      onClick={() => void open(h)}
                      onKeyDown={(e) => e.key === 'Enter' && void open(h)}
                      onContextMenu={(e) =>
                        openMenu(e, [
                          { label: 'Open', action: () => void open(h) },
                          { label: 'Copy line', action: () => void navigator.clipboard.writeText(h.text).then(() => getState().toast('Copied the line.', 'success')) },
                          { separator: true },
                          { label: 'Replace this match…', action: () => void replaceOne(h) }
                        ])
                      }
                      title={`${projectRelative(file)}:${h.line}`}
                    >
                      <span className="ln">{h.line}</span>
                      <span className="txt">
                        {start > 0 ? '…' : ''}
                        {h.text.slice(start, h.col - 1)}
                        <mark>{h.text.slice(h.col - 1, h.col - 1 + h.len)}</mark>
                        {h.text.slice(h.col - 1 + h.len, h.col - 1 + h.len + 120)}
                      </span>
                    </div>
                  )
                })}
            </div>
          )
        })}
      </div>
      {menu}
    </div>
  )
}
