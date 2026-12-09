// Smart "$" pairing and the arrow/coordinate/path contexts used by completion.
import { dollarAction, dollarMathState } from '../src/renderer/src/editor/dollar'
import { keyvalContext } from '../src/renderer/src/editor/keyvals'
import { wordCount } from '../src/renderer/src/util/wordCount'
import { beginIndent, usepackageInsert } from '../src/renderer/src/editor/text'
import { reindentLatex } from '../src/renderer/src/util/reindent'
import { buildGrid, parsePasted } from '../src/renderer/src/util/tableGen'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

export default async function run(): Promise<number> {
  const BS = '\\'
  check('$ pairs in text', dollarAction('Price ', 'Price ', '').kind === 'pair')
  check('$ closes open inline math', dollarAction('Price $x+1', 'Price $x+1', '').kind === 'default')
  check('$ steps over the auto-inserted $', dollarAction('Price $x+1', 'Price $x+1', '$').kind === 'skip')
  check('$ after closed math pairs again', dollarAction('a $x$ and ', 'a $x$ and ', '').kind === 'pair')
  check('\\$ is a plain dollar', dollarAction('costs ' + BS, 'costs ' + BS, '').kind === 'default')
  check('escaped dollars are not math', dollarMathState('cost ' + BS + '$5 ') === null)
  check('$$ display', dollarMathState('$$ x ') === 'display')
  check('comment ignored', dollarMathState('a % $ not math\n') === null)
  check('paragraph break ends inline math', dollarMathState('a $x\n\nb ') === null)
  check('no pair before a word', dollarAction('see ', 'see ', 'x').kind === 'default')

  // colormap={name}{| : the second group belongs to the key "colormap"
  const kv = keyvalContext(BS + 'pgfplotsset{colormap={my}{\n  rg', '')
  check('multi-group value owner', kv?.chain[0] === 'colormap' && kv.chainGroups[0] === 1 && kv.prefix === 'rg', kv)
  // Lists without commas: items end after a closed group plus whitespace, or at ";".
  const ws = keyvalContext(BS + 'pgfplotsset{colormap={my}{\n  rgb255=(68,1,84)\n  rgb255=(72,40,120)\n  rg', '')
  check('whitespace-separated items', ws?.mode === 'key' && ws.prefix === 'rg' && ws.chainGroups[0] === 1, ws)
  const sc = keyvalContext(BS + 'pgfplotsset{colormap={my}{color(0cm)=(blue); co', '')
  check('semicolon-separated items', sc?.mode === 'key' && sc.prefix === 'co', sc)
  const val = keyvalContext(BS + 'draw[fill=red!20 dra', '')
  check('spaces inside a plain value do not split it', val?.mode === 'value' && val.key === 'fill' && val.prefix === 'red!20 dra', val)
  const kv2 = keyvalContext(BS + 'addplot3[contour gnuplot={levels={0.1,0.2}, draw col', '')
  check('nested key chain', kv2?.target === BS + 'addplot3' && kv2.chain[0] === 'contour gnuplot' && kv2.prefix === 'draw col', kv2)

  // Word count: body prose only (no preamble, comments, math, labels, pictures, command names).
  const doc = [
    BS + 'documentclass{article}',
    BS + 'usepackage{amsmath} % preamble words are not counted',
    BS + 'begin{document}',
    BS + 'section{Intro}' + BS + 'label{sec:intro}',
    "Hello world, it's " + BS + 'textbf{bold} text with $x^2 + y$ math. % a comment',
    BS + 'begin{equation*} E = mc^2 ' + BS + 'end{equation*}',
    BS + 'begin{tikzpicture}' + BS + 'draw (0,0) -- (1,1) node {A};' + BS + 'end{tikzpicture}',
    'See ' + BS + 'ref{sec:intro} and 42 others.',
    BS + 'end{document}'
  ].join('\n')
  // Intro, Hello, world, it's, bold, text, with, math, See, and, others
  check('word count', wordCount(doc) === 11, wordCount(doc))
  check('word count without a document environment', wordCount('Just three words') === 3)

  // \end{env} lines up with the \begin{env} that is still open (nested and commented ones skipped).
  const nest = ['  ' + BS + 'begin{itemize}', '    ' + BS + 'item a', '\t' + BS + 'begin{itemize}', '\t\t' + BS + 'item b', '\t' + BS + 'end{itemize}', '    % ' + BS + 'begin{itemize}', '    ' + BS + 'item c', ''].join('\n')
  check('begin indent of the open environment', beginIndent(nest, 'itemize') === '  ', JSON.stringify(beginIndent(nest, 'itemize')))
  check('begin indent when nothing is open', beginIndent(BS + 'begin{x}' + BS + 'end{x}', 'x') === null)

  // Fix indentation: environments, braces, multi-line [..] lists, \[..\]; verbatim and comments untouched.
  const messy = [
    BS + 'begin{document}',
    '      ' + BS + 'begin{itemize}',
    BS + 'item one % a { in a comment',
    '  ' + BS + 'item two ' + BS + 'verb|{|',
    BS + 'end{itemize}',
    BS + 'begin{axis}[',
    'xlabel={$x$},',
    '      ymin=0,',
    ']',
    BS + 'addplot {x^2};',
    BS + 'end{axis}',
    BS + 'newcommand{' + BS + 'foo}{%',
    'bar}',
    BS + '[',
    'a = [0, 1)',
    BS + ']',
    BS + 'begin{verbatim}',
    '   keep   {  this',
    '  ' + BS + 'end{verbatim}',
    '',
    BS + 'end{document}'
  ].join('\n')
  const want = [
    BS + 'begin{document}',
    BS + 'begin{itemize}',
    '\t' + BS + 'item one % a { in a comment',
    '\t' + BS + 'item two ' + BS + 'verb|{|',
    BS + 'end{itemize}',
    BS + 'begin{axis}[',
    '\t\txlabel={$x$},',
    '\t\tymin=0,',
    '\t]',
    '\t' + BS + 'addplot {x^2};',
    BS + 'end{axis}',
    BS + 'newcommand{' + BS + 'foo}{%',
    '\tbar}',
    BS + '[',
    '\ta = [0, 1)',
    BS + ']',
    BS + 'begin{verbatim}',
    '   keep   {  this',
    BS + 'end{verbatim}',
    '',
    BS + 'end{document}'
  ]
  const got = reindentLatex(messy, '\t')
  const diff = got.map((l, i) => (l === want[i] ? '' : `${i + 1}: ${JSON.stringify(l)} != ${JSON.stringify(want[i])}`)).filter(Boolean)
  check('fix indentation', diff.length === 0 && got.length === want.length, diff)

  // Insert Table/Matrix
  const grid = [['Name', 'Value'], ['alpha', '1'], ['b', '22']]
  const tabAll = buildGrid({ kind: 'table', cells: grid, align: 'c', lines: 'all', float: false, caption: '', label: '' })
  check(
    'table, all lines',
    tabAll ===
      [
        '\\begin{tabular}{|c|c|}',
        '  \\hline',
        '  Name  & Value \\\\',
        '  \\hline',
        '  alpha & 1 \\\\',
        '  \\hline',
        '  b     & 22 \\\\',
        '  \\hline',
        '\\end{tabular}'
      ].join('\n'),
    tabAll
  )
  const tabHead = buildGrid({ kind: 'table', cells: grid, align: 'l', lines: 'header', float: true, caption: 'Results', label: 'tab:res' }, '\t')
  check(
    'table, header rule, float',
    tabHead ===
      [
        '\\begin{table}[htbp]',
        '\t\\centering',
        '\t\\caption{Results}',
        '\t\\label{tab:res}',
        '\t\\begin{tabular}{ll}',
        '\t\t\\hline',
        '\t\tName  & Value \\\\',
        '\t\t\\hline',
        '\t\talpha & 1 \\\\',
        '\t\tb     & 22 \\\\',
        '\t\t\\hline',
        '\t\\end{tabular}',
        '\\end{table}'
      ].join('\n'),
    tabHead
  )
  const tabNone = buildGrid({ kind: 'table', cells: [['x']], align: 'r', lines: 'none', float: false, caption: '', label: '' })
  check('table, no lines', tabNone === '\\begin{tabular}{r}\n  x \\\\\n\\end{tabular}', tabNone)
  const mat = buildGrid({ kind: 'matrix', cells: [['1', '0'], ['0', '1']], env: 'pmatrix', display: true })
  check('matrix in display math', mat === '\\[\n  \\begin{pmatrix}\n    1 & 0 \\\\\n    0 & 1\n  \\end{pmatrix}\n\\]', mat)
  const matInline = buildGrid({ kind: 'matrix', cells: [['a', 'b']], env: 'bmatrix', display: false })
  check('matrix without wrapper', matInline === '\\begin{bmatrix}\n  a & b\n\\end{bmatrix}', matInline)
  check('pasted spreadsheet cells', JSON.stringify(parsePasted('a\tb\r\nc\td\r\n')) === '[["a","b"],["c","d"]]', parsePasted('a\tb\r\nc\td\r\n'))
  const pre = '\\documentclass{article}\n\\usepackage{graphicx}\n% \\usepackage{x}\n\\begin{document}\n\\usepackage{late}\n'
  const ins = usepackageInsert(pre, 'amsmath')
  check('usepackage goes after the last preamble package', !!ins && pre.slice(0, ins.offset) === '\\documentclass{article}\n\\usepackage{graphicx}\n', ins)
  const bare = usepackageInsert('\\documentclass{article}', 'amsmath')
  check('usepackage after a final documentclass line', bare?.offset === 23 && bare.text === '\n\\usepackage{amsmath}', bare)
  check('no preamble, no usepackage', usepackageInsert('Just text', 'amsmath') === null)
  return failed
}
