// The generic source scanner. Every fixture uses an invented package ("zork") on purpose:
// nothing here may depend on knowing a real package.
import {
  declKind,
  delimiterKeywords,
  kindsFor,
  libraryFiles,
  scanDecls,
  scanLibraryRefs,
  scanSetters,
  scanTemplates,
  scanUsage,
  signatureAt,
  unifyDeclarers
} from '../src/shared/latexScan'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

export default async function run(): Promise<number> {
  // Declarers: the command name says what kind of thing it declares.
  check('declKind prefix+declare+kind', declKind('zorkdeclaregizmo') === 'gizmo')
  check('declKind kind+declare', declKind('gizmodeclare') === 'gizmo')
  check('declKind kind+let', declKind('gizmolet') === 'gizmo')
  check('declKind plural', declKind('zorkdefinewidgets') === 'widget')
  check('declKind ignores other commands', declKind('zorkdraw') === null)

  const kinds = unifyDeclarers(['zorkdeclaregizmo', 'zorkdeclaregizmoalias'])
  check('declarer variants share a kind', kinds.get('zorkdeclaregizmoalias') === 'gizmo', [...kinds])
  check('kindsFor picks exact over prefix', JSON.stringify(kindsFor('gizmo', ['gizmo', 'gizmomap'])) === '["gizmo"]')

  const src = String.raw`
\zorkdeclaregizmo{spinner}{\port{left}{}\port{right}{}}
\zorkdeclaregizmo{wheel}{\port{left}{}\port{top}{}}
\zorkdeclaregizmo{lever}{\port{bottom}{}}
\zorkset{palette={hot}{red, yellow}}
`
  const decls = scanDecls(src)
  const has = (d: string, n: string): boolean => decls.some(([a, b]) => a === d && b === n)
  check('declarations found', has('zorkdeclaregizmo', 'spinner') && has('zorkdeclaregizmo', 'lever'), decls)
  check('sub-declarations used in 3 bodies', has('^port', 'left') && has('^port', 'bottom'), decls)
  check('pair form key={name}{spec}', has('=palette', 'hot'), decls)

  // Keyword parser: \def\zork@s pin{...} reads "spin" after seeing "s".
  const kw = delimiterKeywords('\\def\\zork@s pin{\\zork@dospin}\n', 'spin it. spin again.\n\\def\\zork@s pin{}')
  check('delimited-macro keywords', kw.includes('spin'), kw)

  // Usage: statements, "(name.part)", "(phrase:" and punctuation-led options.
  const u = scanUsage(String.raw`\zap (a.east) whirl[fast] {x} (b); \zap (c.west) -- (d); \zap[->] (in sys: 1) gear (2);`)
  check('statements counted', u.stmts.zap === 3, u.stmts)
  check('statement words with groups', (u.words['zap\u0000whirl\u0000[{'] ?? 0) === 1, u.words)
  check('dot pairs', u.dots['a\u0000east'] === 1, u.dots)
  check('colon phrases', u.colons['in sys'] === 1, u.colons)
  check('punctuation-led options', u.punct['>'] === 1, u.punct)

  // Signatures for Task 2.
  const t1 = '\\newcommand\\zorkbox[2][blue]{x}'
  check('newcommand signature', signatureAt(t1, t1.indexOf('[2]'), 'newcommand') === '[opt]{arg2}', signatureAt(t1, t1.indexOf('[2]'), 'newcommand'))
  const t2 = '\\NewDocumentCommand\\zorkit{s o m}{x}'
  check('xparse signature', signatureAt(t2, t2.indexOf('{s'), 'NewDocumentCommand') === '*[opt]{arg1}')
  const t3 = '\\def\\zorkat(#1,#2){x}'
  check('delimited def signature', signatureAt(t3, t3.indexOf('('), 'def') === '(arg1,arg2)')

  // Setters: what key path a command hands its argument to.
  const setters = scanSetters(String.raw`
\def\zorkset#1{\pgfqkeys{/zork}{#1}}
\NewDocumentCommand\zorksetup{m}{\keys_set:nn{zork}{#1}}
\newcommand\zorkopts[1]{\setkeys{zork}{#1}}
\def\zorkuselib#1{\zorkset{library/.cd,#1}}
`)
  const set = Object.fromEntries(setters)
  check('pgfkeys setter', set.zorkset === '/zork', setters)
  check('l3keys setter', set.zorksetup === '/zork', setters)
  check('xkeyval setter', set.zorkopts === '/xkv/zork', setters)
  check('chained setter', set.zorkuselib === '\u0001zorkset/library', setters)

  // Libraries: \usezorklibrary{fancy} plus a loader template "zorklibrary*.code.tex".
  const refs = scanLibraryRefs('\\usezorklibrary{fancy, plain}')
  check('library refs', refs.length === 2 && refs[0][0] === 'zork' && refs[0][1] === 'fancy', refs)
  const tps = scanTemplates('\\input{zorklibrary\\zork@temp.code.tex}')
  check('loader templates', tps.includes('zorklibrary*.code.tex'), tps)
  check('library files', libraryFiles('zork', 'fancy', new Map(tps.map((t) => [t, new Set(['zorkcore'])])))[0] === 'zorklibraryfancy.code.tex')
  const viaOwnSource = libraryFiles('zork', 'fancy', new Map([['gadgetlibrary*.code.tex', new Set(['zork'])], ['otherlib*.tex', new Set(['other'])]]))
  check('templates used by the stem own sources', viaOwnSource.length === 1 && viaOwnSource[0] === 'gadgetlibraryfancy.code.tex', viaOwnSource)
  return failed
}
