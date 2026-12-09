import { Grid3x3, X } from 'lucide-react'
import { useEffect, useRef, useState, type ClipboardEvent, type ReactNode } from 'react'
import { create } from 'zustand'
import { api } from '../api'
import { envDefined, refreshActivePackages } from '../editor/completion'
import { mathAt } from '../editor/mathRegion'
import { getEntry } from '../editor/models'
import { indexText } from '../editor/projectIndex'
import { usepackageInsert } from '../editor/text'
import { monaco } from '../editor/monaco'
import { effectiveRoot } from '../project'
import { getState } from '../store'
import { buildGrid, parsePasted, type MatrixEnv, type TableLines } from '../util/tableGen'
import { getEditor } from './Editor'

const useInsertGrid = create<{ open: boolean }>(() => ({ open: false }))

export function showInsertGrid(): void {
  if (!getEditor()?.getModel()) return getState().toast('Open a .tex file first.')
  useInsertGrid.setState({ open: true })
}

const MAX_ROWS = 50
const MAX_COLS = 20
const MATRICES: [MatrixEnv, string][] = [
  ['pmatrix', '( )  pmatrix'],
  ['bmatrix', '[ ]  bmatrix'],
  ['Bmatrix', '{ }  Bmatrix'],
  ['vmatrix', '| |  vmatrix'],
  ['Vmatrix', '‖ ‖  Vmatrix'],
  ['matrix', 'none  matrix']
]
// Who defines the matrix environments, for the one-click fix when the document does not load it.
const MATRIX_PACKAGE = 'amsmath'

function resize(cells: string[][], rows: number, cols: number): string[][] {
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => cells[r]?.[c] ?? ''))
}

/** Add \usepackage{name} to the main file's preamble: in the editor when it is open (undoable), else on disk. */
async function addPackage(name: string): Promise<boolean> {
  const root = await effectiveRoot()
  if (!root) return false
  const entry = getEntry(root)
  const text = entry ? entry.model.getValue() : await api.fs.read(root)
  const ins = usepackageInsert(text, name)
  if (!ins) return false
  if (entry) {
    const at = entry.model.getPositionAt(ins.offset)
    entry.model.pushStackElement()
    entry.model.pushEditOperations([], [{ range: new monaco.Range(at.lineNumber, at.column, at.lineNumber, at.column), text: ins.text }], () => null)
    entry.model.pushStackElement()
  } else {
    const next = text.slice(0, ins.offset) + ins.text + text.slice(ins.offset)
    await api.fs.write(root, next)
    indexText(root, next)
  }
  void refreshActivePackages()
  return true
}

export function InsertGridDialog(): ReactNode {
  const open = useInsertGrid((s) => s.open)
  const [kind, setKind] = useState<'table' | 'matrix'>('table')
  const [cells, setCells] = useState<string[][]>(() => resize([], 3, 3))
  const [align, setAlign] = useState<'l' | 'c' | 'r'>('c')
  const [lines, setLines] = useState<TableLines>('header')
  const [float, setFloat] = useState(true)
  const [caption, setCaption] = useState('')
  const [label, setLabel] = useState('')
  const [env, setEnv] = useState<MatrixEnv>('pmatrix')
  const [display, setDisplay] = useState(true)
  const [inMath, setInMath] = useState(false)
  const [added, setAdded] = useState(false)
  const grid = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const ed = getEditor()
    const model = ed?.getModel()
    const pos = ed?.getPosition()
    const math = !!model && !!pos && !!mathAt(model.getValue(), model.getOffsetAt(pos))
    // Inside a formula a matrix is the likely want, and it must not open another display.
    setInMath(math)
    if (math) setKind('matrix')
    setDisplay(!math)
    setCells(resize([], 3, 3))
    setCaption('')
    setLabel('')
    setAdded(false)
    setTimeout(() => grid.current?.querySelector('input')?.focus(), 30)
  }, [open])

  if (!open) return null
  const close = (): void => useInsertGrid.setState({ open: false })
  const rows = cells.length
  const cols = cells[0]?.length ?? 1
  const needsPkg = kind === 'matrix' && !added && !envDefined(env)

  const setCell = (r: number, c: number, v: string): void => setCells((old) => old.map((row, i) => (i === r ? row.map((x, j) => (j === c ? v : x)) : row)))

  const paste = (r: number, c: number, e: ClipboardEvent<HTMLInputElement>): void => {
    const text = e.clipboardData.getData('text/plain')
    if (!/[\t\n]/.test(text.replace(/\r?\n$/, ''))) return
    e.preventDefault()
    const block = parsePasted(text)
    const needRows = Math.min(MAX_ROWS, Math.max(rows, r + block.length))
    const needCols = Math.min(MAX_COLS, Math.max(cols, c + Math.max(...block.map((b) => b.length))))
    setCells((old) => {
      const next = resize(old, needRows, needCols)
      block.forEach((row, i) => row.forEach((v, j) => r + i < needRows && c + j < needCols && (next[r + i][c + j] = v)))
      return next
    })
  }

  const insert = (): void => {
    const ed = getEditor()
    const model = ed?.getModel()
    const sel = ed?.getSelection()
    if (!ed || !model || !sel) return
    const o = model.getOptions()
    const unit = o.insertSpaces ? ' '.repeat(o.indentSize) : '\t'
    const indent = /^[ \t]*/.exec(model.getLineContent(sel.startLineNumber))![0]
    const code =
      kind === 'table'
        ? buildGrid({ kind, cells, align, lines, float, caption, label }, unit)
        : buildGrid({ kind, cells, env, display: display && !inMath }, unit)
    ed.pushUndoStop()
    ed.executeEdits('insert-grid', [{ range: sel, text: code.replace(/\n/g, '\n' + indent), forceMoveMarkers: true }])
    ed.pushUndoStop()
    close()
    ed.focus()
  }

  const count = (v: string, max: number): number => Math.max(1, Math.min(max, Math.floor(Number(v)) || 1))

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div
        className="modal new-project insert-grid"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close()
          if (e.key === 'Enter' && e.ctrlKey) insert()
        }}
      >
        <button className="icon-btn modal-close" onClick={close} aria-label="Close">
          <X size={16} />
        </button>
        <h3>Insert {kind}</h3>
        <div className="ig-top">
          <div className="ig-kind" role="tablist">
            <button className={`chip ${kind === 'table' ? 'sel' : ''}`} role="tab" aria-selected={kind === 'table'} onClick={() => setKind('table')}>
              Table
            </button>
            <button className={`chip ${kind === 'matrix' ? 'sel' : ''}`} role="tab" aria-selected={kind === 'matrix'} onClick={() => setKind('matrix')}>
              Matrix
            </button>
          </div>
          <label>
            Rows <input type="number" min={1} max={MAX_ROWS} value={rows} onChange={(e) => setCells((old) => resize(old, count(e.target.value, MAX_ROWS), cols))} />
          </label>
          <label>
            Columns <input type="number" min={1} max={MAX_COLS} value={cols} onChange={(e) => setCells((old) => resize(old, rows, count(e.target.value, MAX_COLS)))} />
          </label>
        </div>
        <div ref={grid} className="ig-grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(72px, 1fr))` }}>
          {cells.map((row, r) =>
            row.map((v, c) => (
              <input
                key={`${r}-${c}`}
                className={r === 0 && kind === 'table' && lines === 'header' ? 'ig-head' : undefined}
                value={v}
                aria-label={`Row ${r + 1}, column ${c + 1}`}
                spellCheck={false}
                onChange={(e) => setCell(r, c, e.target.value)}
                onPaste={(e) => paste(r, c, e)}
              />
            ))
          )}
        </div>
        <div className="np-preview ig-tip">Tab moves between cells. Paste cells copied from a spreadsheet to fill the grid.</div>
        {kind === 'table' ? (
          <>
            <div className="field">
              <label>Column alignment</label>
              <select value={align} onChange={(e) => setAlign(e.target.value as 'l' | 'c' | 'r')}>
                <option value="l">Left</option>
                <option value="c">Center</option>
                <option value="r">Right</option>
              </select>
            </div>
            <div className="field">
              <label>Lines</label>
              <select value={lines} onChange={(e) => setLines(e.target.value as TableLines)}>
                <option value="header">Top, below the header, bottom</option>
                <option value="all">All (grid)</option>
                <option value="none">None</option>
              </select>
            </div>
            <div className="field">
              <label>Floating table</label>
              <label className="check">
                <input type="checkbox" checked={float} onChange={(e) => setFloat(e.target.checked)} /> Wrap in a table float with a caption and label
              </label>
            </div>
            {float && (
              <>
                <div className="field">
                  <label>Caption</label>
                  <input value={caption} placeholder="Optional" onChange={(e) => setCaption(e.target.value)} />
                </div>
                <div className="field">
                  <label>Label</label>
                  <input value={label} placeholder="e.g. tab:results" onChange={(e) => setLabel(e.target.value)} />
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <div className="field">
              <label>Brackets</label>
              <select value={env} onChange={(e) => setEnv(e.target.value as MatrixEnv)}>
                {MATRICES.map(([id, text]) => (
                  <option key={id} value={id}>
                    {text}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Display math</label>
              {inMath ? (
                <span className="np-preview" style={{ margin: 0 }}>The cursor is already inside a formula.</span>
              ) : (
                <label className="check">
                  <input type="checkbox" checked={display} onChange={(e) => setDisplay(e.target.checked)} /> Wrap in <code>\[ … \]</code>
                </label>
              )}
            </div>
            {needsPkg && (
              <div className="hint-bar ig-warn">
                <span>
                  <code>{env}</code> needs the <code>{MATRIX_PACKAGE}</code> package, which this document does not load.
                </span>
                <button
                  className="btn small"
                  onClick={() =>
                    void addPackage(MATRIX_PACKAGE).then((ok) => (ok ? setAdded(true) : getState().toast(`Could not find the preamble. Add \\usepackage{${MATRIX_PACKAGE}} by hand.`, 'error')))
                  }
                >
                  Add \usepackage{'{'}
                  {MATRIX_PACKAGE}
                  {'}'}
                </button>
              </div>
            )}
          </>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={insert} title="Ctrl+Enter">
            <Grid3x3 size={14} /> Insert
          </button>
        </div>
      </div>
    </div>
  )
}
