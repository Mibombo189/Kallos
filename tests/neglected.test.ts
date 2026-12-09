// Part A logic: tab operations, web-search queries from log lines, and which words spell check sees.
import { moveTab, restoreTabs, tabsToClose } from '../src/renderer/src/util/tabOps'
import { webQuery } from '../src/shared/logParser'
import { proseWords, type ProseRules } from '../src/renderer/src/editor/prose'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, JSON.stringify(detail ?? '').slice(0, 300))
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

export default async function run(): Promise<number> {
  console.log('tab operations')
  const tabs = ['a.tex', 'b.tex', 'c.tex', 'd.tex']
  const dirty = (p: string): boolean => p === 'c.tex'
  check('close others', same(tabsToClose(tabs, 'b.tex', 'others', dirty), ['a.tex', 'c.tex', 'd.tex']))
  check('close to the right', same(tabsToClose(tabs, 'b.tex', 'right', dirty), ['c.tex', 'd.tex']))
  check('close to the right of the last tab is nothing', same(tabsToClose(tabs, 'd.tex', 'right', dirty), []))
  check('close all', same(tabsToClose(tabs, 'b.tex', 'all', dirty), tabs))
  check('close saved skips unsaved tabs', same(tabsToClose(tabs, 'b.tex', 'saved', dirty), ['a.tex', 'b.tex', 'd.tex']))
  check('unknown target closes nothing to the right', same(tabsToClose(tabs, 'x.tex', 'right', dirty), []))
  check('paths compare with the given test', same(tabsToClose(['A.tex', 'b.tex'], 'a.tex', 'right', dirty, (x, y) => x.toLowerCase() === y.toLowerCase()), ['b.tex']))

  check('move forward', same(moveTab(tabs, 0, 2), ['b.tex', 'c.tex', 'a.tex', 'd.tex']))
  check('move back', same(moveTab(tabs, 3, 1), ['a.tex', 'd.tex', 'b.tex', 'c.tex']))
  check('move to same place keeps order', same(moveTab(tabs, 1, 1), tabs))
  check('move out of range keeps order', same(moveTab(tabs, 7, 1), tabs))
  check('move does not change the input', same(tabs, ['a.tex', 'b.tex', 'c.tex', 'd.tex']))

  const exists = (p: string): boolean => p !== 'gone.tex'
  const r1 = restoreTabs(['a.tex', 'gone.tex', 'b.tex'], 'b.tex', exists)
  check('restore skips missing files', same(r1, { tabs: ['a.tex', 'b.tex'], active: 'b.tex' }), r1)
  const r2 = restoreTabs(['a.tex', 'gone.tex'], 'gone.tex', exists)
  check('missing active tab falls back to the last tab', same(r2, { tabs: ['a.tex'], active: 'a.tex' }), r2)
  const r3 = restoreTabs([], undefined, exists)
  check('nothing saved restores nothing', same(r3, { tabs: [], active: null }), r3)

  console.log('web search query from a log line')
  const q1 = webQuery('./chapters/intro.tex:12: Undefined control sequence.')
  check('file:line prefix removed, LaTeX added', q1 === 'LaTeX Undefined control sequence.', q1)
  const q2 = webQuery("! LaTeX Error: File `C:\\Users\\someone\\proj\\foo.sty' not found.")
  check('folders dropped, file name kept', q2 === "! LaTeX Error: File `foo.sty' not found." && !q2.includes('someone'), q2)
  const q3 = webQuery('Package pgfplots Warning: running in backwards compatibility mode on input line 7 of /home/me/x/main.tex.')
  check('posix path reduced to its name', q3.includes('main.tex') && !q3.includes('/home/me'), q3)
  check('long lines are capped', webQuery('x'.repeat(500)).length <= 200)
  check('empty line gives empty query', webQuery('   ') === '')

  console.log('words spell check sees')
  const rules: ProseRules = {
    // \label, \ref, \cite, \usepackage and \begin args are not prose; \textbf/\section/\href's 2nd arg are.
    argIsProse: (cmd, i) => !/^\\(label|ref|cite|usepackage|begin|includegraphics)$/.test(cmd) && !(cmd === '\\href' && i === 0),
    envKind: (env) => (/^(equation|align)\*?$/.test(env) ? 'math' : /^(lstlisting|verbatim)$/.test(env) ? 'verbatim' : 'text'),
    inlineVerbatim: (cmd) => cmd === '\\verb'
  }
  const words = (t: string, from?: number, to?: number): string[] => proseWords(t, rules, from, to).map((w) => w.word)
  const w1 = words('Helo wrld \\textbf{bold txt} \\label{fig:wrongg} see \\ref{sec:intrro}.')
  check('prose and prose args are checked; labels and refs are not', same(w1, ['Helo', 'wrld', 'bold', 'txt', 'see']), w1)
  const w2 = words('Inline $\\alpha + betta$ and \\(gama\\) and \\[deltta\\] end')
  check('inline and display math skipped', same(w2, ['Inline', 'and', 'and', 'end']), w2)
  const w3b = words('one \\begin{equation} xx = fooo \\end{equation} two \\begin{lstlisting}\nint mian;\n\\end{lstlisting} three')
  check('math and verbatim environments skipped (words)', same(w3b, ['one', 'two', 'three']), w3b)
  const w4 = words('text % a commment here\nnext \\verb|codde| last')
  check('comments and inline verbatim skipped', same(w4, ['text', 'next', 'last']), w4)
  const w5 = words('\\item[lbl] Itemm \\usepackage[utf8]{inputenc} \\section*{Introduktion}')
  check('optional args skipped, starred commands read', same(w5, ['Itemm', 'Introduktion']), w5)
  const w6 = words('\\href{https://exampel.org}{linkk text} \\begin{itemize} inside \\end{itemize}')
  check('per-argument rules apply; text environments are prose', same(w6, ['linkk', 'text', 'inside']), w6)
  const w7 = words("Don't 50\\% and \\$5 x2y well-known")
  check('apostrophes kept, escapes and words with digits skipped', same(w7, ["Don't", 'and', 'well', 'known']), w7)
  const t8 = 'aa \\begin{equation}\nbb\n\\end{equation} cc dd'
  const w8 = proseWords(t8, rules, t8.indexOf('bb'), t8.length).map((w) => w.word)
  check('a range starting inside math still knows it is math', same(w8, ['cc', 'dd']), w8)
  const w9 = proseWords('ab cd', rules)
  check('word offsets are exact', same(w9, [{ word: 'ab', start: 0 }, { word: 'cd', start: 3 }]), w9)
  const w10 = words('{\\bf Groupd} \\textcolor{red}{Colr}', undefined, undefined)
  check('plain groups inherit prose', w10.includes('Groupd') && w10.includes('Colr'), w10)
  return failed
}
