import { readFileSync } from 'fs'
import { errorSpot, parseLog, spotColumns } from '@shared/logParser'
import { parseBib, plainBib, shortAuthors } from '@shared/bib'
import { applyStub, braceBalance, locateRunaway, maskComments, planStub, scanEnvs } from '../src/main/recovery'
import { keyvalContext } from '../src/renderer/src/editor/keyvals'
import { parseCwl, toSnippet } from '../src/renderer/src/editor/cwl'

let failures = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failures++
    console.log(`  FAIL ${name}`, JSON.stringify(detail ?? ''))
  }
}

export default async function run(): Promise<number> {
  console.log('log parser')
  const ok = parseLog(readFileSync('tests/fixture-ok.log', 'utf8'))
  const errs = ok.issues.filter((i) => i.severity === 'error')
  check('finds tikz semicolon error on line 9', errs.some((e) => e.line === 9 && /semicolon/.test(e.message)), errs)
  check('finds undefined control sequence on line 17', errs.some((e) => e.line === 17 && /Undefined control/.test(e.message)))
  check('error has TeX context', !!errs[0]?.context?.includes('l.9'), errs[0])
  check('file is reported', errs[0]?.file === 'ok.tex', errs[0]?.file)
  check('pages = 1', ok.pages === 1, ok.pages)
  check('not fatal', !ok.fatal, ok.fatalReason)
  const bad = parseLog(readFileSync('tests/fixture-bad.log', 'utf8'))
  check('bad.log has errors', bad.issues.filter((i) => i.severity === 'error').length >= 3)

  // The exact spot TeX stopped at, from the "l.N" context, mapped onto the source line.
  const undef = bad.issues.find((i) => i.line === 7 && /Undefined control/.test(i.message))
  const spot = errorSpot(undef?.context)
  check('error spot token', spot?.token === '\\draw' && spot.after === '(0,0) -- (1,1);', spot)
  check('error spot columns', JSON.stringify(spot && spotColumns(spot, '  \\draw (0,0) -- (1,1);')) === '[3,8]', spot && spotColumns(spot, '  \\draw (0,0) -- (1,1);'))
  const endSpot = errorSpot(bad.issues.find((i) => i.line === 8)?.context)
  check('error spot keeps a command with its argument', endSpot?.token === '\\end{tikzpicture}', endSpot)
  const cut = errorSpot('l.40 ...a very long line and then \\undefinedmacro\n   rest')
  check('error spot in a long, cut line', JSON.stringify(cut && spotColumns(cut, 'x '.repeat(60) + 'a very long line and then \\undefinedmacro rest')) === JSON.stringify([147, 162]))
  check('no spot without context', errorSpot('Something else') === null)

  const spaced = parseLog('(Lab Report.tex\n(Lab Report.bbl\nLaTeX Warning: Empty `thebibliography\' environment on input line 3.\n))')
  check('file names with spaces tracked', spaced.issues[0]?.file === 'Lab Report.bbl', spaced.issues[0])

  console.log('bib')
  const bib = parseBib(readFileSync('tests/fixture.bib', 'utf8'))
  const keys = bib.map((e) => e.key)
  check('bib keys (comments, @string, @preamble skipped; broken entry tolerated)', JSON.stringify(keys) === JSON.stringify(['knuth1984', 'lamport94', 'many-authors', 'broken', 'paren:key', 'after']), keys)
  const knuth = bib.find((e) => e.key === 'knuth1984')
  check('bib type lower-cased and nested braces kept', knuth?.type === 'article' && knuth.fields.title === 'Literate {P}rogramming', knuth)
  check('bib @string and # concatenation', knuth?.fields.journal === 'TUGboat Journal', knuth?.fields.journal)
  check('bib bare number and month macro', knuth?.fields.year === '1984' && knuth.fields.month === 'May', knuth?.fields)
  check('bib entry line', knuth?.line === 6, knuth?.line)
  const lam = bib.find((e) => e.key === 'lamport94')
  check('bib quoted value with braces', lam?.fields.title === '{\\LaTeX}: A Document Preparation System', lam?.fields.title)
  check('bib short authors (two, accents as characters)', shortAuthors(lam?.fields.author) === 'Lamport and Müller', shortAuthors(lam?.fields.author))
  const many = bib.find((e) => e.key === 'many-authors')
  check('bib short authors (et al.)', shortAuthors(many?.fields.author) === 'One et al.', shortAuthors(many?.fields.author))
  check('bib plain text', plainBib(many?.fields.title) === 'Café & Naïve Tests', plainBib(many?.fields.title))
  check('bib plain text keeps TeX logos and symbols', plainBib(lam?.fields.title) === 'LaTeX: A Document Preparation System' && plainBib('Sm{\\o}rgrav \\emph{et} \\ss') === 'Smørgrav et ß', [plainBib(lam?.fields.title), plainBib('Sm{\\o}rgrav \\emph{et} \\ss')])
  check('bib paren entry and url kept', bib.find((e) => e.key === 'paren:key')?.fields.url === 'https://example.com/a_b')
  check('bib unreadable field dropped', bib.find((e) => e.key === 'broken')?.fields.title === undefined)

  console.log('recovery')
  const src = readFileSync('tests/fixture-bad.tex', 'utf8').replace(/\r\n/g, '\n')
  const blocks = scanEnvs(src)
  check('scanEnvs finds tikzpicture', blocks.some((b) => b.env === 'tikzpicture' && b.closed))
  const plan = planStub(src, 7, 'Undefined control sequence', [])
  check('plan stubs the tikzpicture', plan?.env === 'tikzpicture' && plan.startLine === 5 && plan.endLine === 8, plan)
  const stubbed = applyStub(src, plan!)
  check('line count preserved', stubbed.split('\n').length === src.split('\n').length)
  check('placeholder inserted', stubbed.includes('[Kallos]'))
  check('text after kept', stubbed.includes('Text after.'))
  check('stub braces balanced', braceBalance(maskComments(stubbed)) === 0, braceBalance(maskComments(stubbed)))

  const unclosed =
    'A\n\\begin{document}\nIntro\n\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\node at (0,0) {x\n\nProse continues here.\n\\end{document}\n'
  const p2 = planStub(unclosed, null, 'fatal', [])
  check('unclosed tikzpicture stubbed up to prose', p2?.env === 'tikzpicture' && p2.endLine <= 7, p2)
  const out2 = applyStub(unclosed, p2!)
  check('prose kept after unclosed stub', out2.includes('Prose continues here.'))
  const noEnd = '\\documentclass{article}\n\\begin{document}\nHello\n'
  const p3 = planStub(noEnd, null, 'fatal', [])
  check('missing end{document} appended', p3?.kind === 'append', p3)
  const preamble = '\\documentclass{article}\n\\usepackage{doesnotexist}\n\\begin{document}\nHi\n\\end{document}\n'
  const p4 = planStub(preamble, 2, "File `doesnotexist.sty' not found", [])
  check('bad usepackage line commented', p4?.kind === 'comment' && p4.startLine === 2, p4)

  console.log('runaway location')
  const run1 = parseLog(readFileSync('tests/fixture-runaway.log', 'utf8'))
  const rErr = run1.issues.find((i) => i.runaway)
  check('runaway text captured', !!rErr?.runaway?.includes('circle'), rErr)
  check('fatal summary not duplicated', !run1.issues.some((i) => /==> Fatal error/.test(i.message)), run1.issues.map((i) => i.message))
  const rSrc = readFileSync('tests/fixture-runaway.tex', 'utf8').replace(/\r\n/g, '\n')
  const rLine = locateRunaway(rSrc, rErr?.runaway ?? '')
  check('runaway located at the foreach line', rLine === 6, rLine)
  const rPlan = planStub(rSrc, rLine, rErr?.message ?? '', [])
  check('runaway plan stubs tikzpicture', rPlan?.env === 'tikzpicture', rPlan)

  console.log('keyval context')
  const c1 = keyvalContext('\\pgfplotsset{every axis plot/.style={very thick, ', '')
  check('pgfplotsset .style chain', c1?.target === '\\pgfplotsset' && c1.chain[0] === 'every axis plot/.style' && c1.mode === 'key', c1)
  const c2 = keyvalContext('\\begin{axis}[legend style={at={(0.5,-0.1)}, anch', '')
  check('legend style nested', c2?.target === '\\begin{axis}' && c2.chain[0] === 'legend style' && c2.prefix === 'anch', c2)
  const c3 = keyvalContext('\\draw[->, line wi', '')
  check('draw keys', c3?.target === '\\draw' && c3.prefix === 'line wi', c3)
  const c4 = keyvalContext('\\draw (0,0) node[fill=re', '')
  check('node value', c4?.target === '\\node' && c4.mode === 'value' && c4.key === 'fill' && c4.prefix === 're', c4)
  const c5 = keyvalContext('\\usepackage[siunitx, ', ']{circuitikz}')
  check('package options', c5?.target === '\\usepackage/circuitikz', c5)
  const c6 = keyvalContext('\\addplot+[mark=', '')
  check('addplot+ value', c6?.target === '\\addplot+' && c6.key === 'mark', c6)
  const c7 = keyvalContext('\\draw (0,0) -- (', '')
  check('coordinate is not keyval', c7 === null, c7)
  const c8 = keyvalContext('\\tikzset{\n  box/.style={draw, rounded corners,\n    fi', '')
  check('multiline tikzset style', c8?.target === '\\tikzset' && c8.chain[0] === 'box/.style' && c8.prefix === 'fi', c8)
  const c9 = keyvalContext('\\begin{tikzpicture}[every node/.style={', '')
  check('tikzpicture every node', c9?.target === '\\begin{tikzpicture}' && c9.chain[0] === 'every node/.style', c9)
  const c10 = keyvalContext('% \\draw[\ntext', '')
  check('comment ignored', c10 === null, c10)
  const c11 = keyvalContext('\\usetikzlibrary{calc, pos', '')
  check('tikz library list', c11?.target === '\\usetikzlibrary' && c11.prefix === 'pos', c11)

  console.log('cwl')
  const pgf = parseCwl('pgfplots', readFileSync('resources/completion/pgfplots.cwl', 'utf8'))
  const axisBlock = pgf.keyvals.find((b) => b.targets.includes('\\begin{axis}'))
  check('pgfplots axis keys parsed', (axisBlock?.keys.length ?? 0) > 300, axisBlock?.keys.length)
  const ls = axisBlock?.keys.find((k) => k.name === 'legend style')
  check('legend style takes options', !!ls?.takesOptions, ls)
  const lp = axisBlock?.keys.find((k) => k.name === 'legend pos')
  check('legend pos has choices', (lp?.choices?.length ?? 0) >= 4, lp)
  const axisEnv = pgf.commands.find((c) => c.env === 'axis')
  check('axis env snippet', !!axisEnv && axisEnv.snippet.includes('\\\\end{axis}'), axisEnv?.snippet)
  const frac = toSnippet('\\frac{%<num%:translatable%>}{%<den%:translatable%>}').snippet
  check('snippet placeholders', frac === '\\\\frac{${1:num}}{${2:den}}', frac)
  const sec = toSnippet('\\section{title}').snippet
  check('section snippet', sec === '\\\\section{${1:title}}', sec)
  const tikz = parseCwl('tikz', readFileSync('resources/completion/tikz.cwl', 'utf8'))
  const libs = tikz.keyvals.find((b) => b.targets.includes('\\usetikzlibrary'))
  check('tikz libraries listed', !!libs?.keys.some((k) => k.name === 'positioning'))
  return failures
}
