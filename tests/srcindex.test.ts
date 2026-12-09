// Package source parsing (main/srcindex.ts): xkeyval families, prefixes and the
// commands defined next to them.
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { parseFile } from '../src/main/srcindex'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

// Shaped like pst-fractal.tex: keys with the PSTricks prefix, objects defined with \def.
const PST = String.raw`
\pst@addfams{pst-fractal}
\define@key[psset]{pst-fractal}{xWidth}[1cm]{\pssetlength\pst@fractal@xWidth{#1}}
\define@key[psset]{pst-fractal}{type}[Julia]{\def\pst@fractal@type{#1}}
\define@boolkey[psset]{pst-fractal}[Pst@fractal@]{Color}[true]{}
\define@key[psset]{pst-fractal}{maxIter}[255]{\pst@checknum{#1}\pst@fractal@maxIter}
\define@key[psset]{}{precode}{\def\pst@prepscode{#1 }}
\def\psfractal{\pst@object{psfractal}}
\def\psfractal@i{\@ifnextchar({\psfractal@ii}{\psfractal@ii(-1,-1)}}
\long\def\psFern{\pst@object{psFern}}
`

// Plain xkeyval with the default prefix, list forms and a choice key without [bin].
const KV = String.raw`
\define@key{mybox}{width}{\def\mybox@w{#1}}
\define@cmdkeys{mybox}[mybox@]{height,depth}[1pt]
\define@boolkeys{mybox}[mybox@]{framed,shadow}[true]
\define@choicekey*{mybox}{align}{left,center,right}{\def\mybox@a{#1}}
\newenvironment{mybox}[1][]{\setkeys{mybox}{#1}}{}
\newcommand\myboxset[1]{\setkeys{mybox}{#1}}
`

export default async function run(): Promise<number> {
  const pst = parseFile(PST, 'C:/tex/generic/pst-fractal/pst-fractal.tex')
  const pk = new Map(pst.keys.map((k) => [k.p, k]))
  check('prefixed xkeyval keys', pk.has('/xkv/pst-fractal/xWidth') && pk.has('/xkv/pst-fractal/maxIter') && pk.get('/xkv/pst-fractal/xWidth')?.pkg === 'pst-fractal', [...pk.keys()])
  check('prefixed boolkey with macro prefix', pk.get('/xkv/pst-fractal/Color')?.k === 'bool')
  check('psset prefix recorded', pst.xkvFams.some(([p, f]) => p === 'psset' && f === 'pst-fractal'), pst.xkvFams)
  check('empty family skipped', ![...pk.keys()].some((p) => p.includes('precode')))
  check('\\def\'d objects recorded', pst.defs.includes('\\psfractal') && pst.defs.includes('\\psFern'), pst.defs)
  check('@ helpers not recorded', !pst.defs.some((d) => d.includes('@') || d === '\\psfractal@i'))

  const kv = parseFile(KV, 'C:/tex/latex/mybox/mybox.sty')
  const kk = new Map(kv.keys.map((k) => [k.p, k]))
  check('default KV prefix not recorded', kv.xkvFams.length === 0, kv.xkvFams)
  check('cmdkeys list form', kk.get('/xkv/mybox/height')?.k === 'value' && kk.has('/xkv/mybox/depth'))
  check('boolkeys list form', kk.get('/xkv/mybox/framed')?.k === 'bool' && kk.get('/xkv/mybox/shadow')?.k === 'bool')
  check('choicekey without [bin]', kk.get('/xkv/mybox/align')?.k === 'choice' && kk.has('/xkv/mybox/align/center'), [...kk.keys()])
  check('environment and \\newcommand defs', kv.defs.includes('\\begin{mybox}') && kv.defs.includes('\\myboxset'), kv.defs)

  const none = parseFile('\\def\\foo{bar}\\newcommand\\baz{}', 'C:/tex/latex/plain/plain.sty')
  check('no defs without keys', none.defs.length === 0)

  // The real package, when this PC has it installed (MiKTeX per-user).
  const real = join(process.env.LOCALAPPDATA ?? '', 'Programs/MiKTeX/tex/generic/pst-fractal/pst-fractal.tex')
  if (existsSync(real)) {
    const f = parseFile(readFileSync(real, 'latin1'), real)
    const names = f.keys.filter((k) => k.p.startsWith('/xkv/pst-fractal/')).map((k) => k.p.slice(17))
    check('installed pst-fractal.tex keys', ['xWidth', 'type', 'maxIter', 'baseColor', 'Color', 'NbrIter'].every((n) => names.includes(n)), names)
    check('installed pst-fractal.tex defines \\psfractal', f.defs.includes('\\psfractal'))
  }
  return failed
}
