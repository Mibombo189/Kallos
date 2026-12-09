// Turns the Insert Table/Matrix dialog's grid into LaTeX (pure, tested in tests/editor.test.ts).

export type TableLines = 'all' | 'header' | 'none'
export type MatrixEnv = 'matrix' | 'pmatrix' | 'bmatrix' | 'Bmatrix' | 'vmatrix' | 'Vmatrix'

export type GridSpec =
  | { kind: 'table'; cells: string[][]; align: 'l' | 'c' | 'r'; lines: TableLines; float: boolean; caption: string; label: string }
  | { kind: 'matrix'; cells: string[][]; env: MatrixEnv; display: boolean }

/** Rows of "a & b & c", each cell padded to its column's width so the source lines up. */
function rows(cells: string[][]): string[] {
  const cols = Math.max(0, ...cells.map((r) => r.length))
  const width = Array.from({ length: cols }, (_, c) => Math.max(0, ...cells.map((r) => (r[c] ?? '').trim().length)))
  return cells.map((r) =>
    width
      .map((w, c) => (r[c] ?? '').trim().padEnd(w))
      .join(' & ')
      .trimEnd()
  )
}

/** LaTeX for the grid; lines are indented with `unit` per level, the first line not at all. */
export function buildGrid(spec: GridSpec, unit = '  '): string {
  const body = rows(spec.cells)
  if (spec.kind === 'matrix') {
    const lines = [`\\begin{${spec.env}}`, ...body.map((r, i) => unit + r + (i < body.length - 1 ? ' \\\\' : '')), `\\end{${spec.env}}`]
    return (spec.display ? ['\\[', ...lines.map((l) => unit + l), '\\]'] : lines).join('\n')
  }
  const cols = Math.max(1, ...spec.cells.map((r) => r.length))
  const colSpec = spec.lines === 'all' ? `|${Array(cols).fill(spec.align).join('|')}|` : spec.align.repeat(cols)
  const rule = (i: number): boolean =>
    spec.lines === 'all' || (spec.lines === 'header' && (i === 0 || i === 1 || i === body.length))
  const inner: string[] = []
  body.forEach((r, i) => {
    if (rule(i)) inner.push('\\hline')
    inner.push(r + ' \\\\')
  })
  if (rule(body.length)) inner.push('\\hline')
  const tabular = [`\\begin{tabular}{${colSpec}}`, ...inner.map((l) => unit + l), '\\end{tabular}']
  if (!spec.float) return tabular.join('\n')
  const caption = spec.caption.trim()
  const label = spec.label.trim()
  return [
    '\\begin{table}[htbp]',
    unit + '\\centering',
    ...(caption ? [`${unit}\\caption{${caption}}`] : []),
    ...(label ? [`${unit}\\label{${label}}`] : []),
    ...tabular.map((l) => unit + l),
    '\\end{table}'
  ].join('\n')
}

/** Cells from pasted spreadsheet text: rows on newlines, cells on tabs. */
export function parsePasted(text: string): string[][] {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\n+$/, '')
    .split('\n')
    .map((l) => l.split('\t'))
}
