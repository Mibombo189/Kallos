import { existsSync, readFileSync } from 'fs'
import { parseCwl, type CwlPackage } from '../src/renderer/src/editor/cwl'
import { buildFamilies } from '../src/renderer/src/editor/families'
import { keyvalContext } from '../src/renderer/src/editor/keyvals'

let failures = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failures++
    console.log(`  FAIL ${name}`, JSON.stringify(detail ?? '').slice(0, 300))
  }
}

function load(names: string[]): CwlPackage[] {
  const seen = new Map<string, CwlPackage>()
  const visit = (n: string): void => {
    if (seen.has(n)) return
    const f = `resources/completion/${n}.cwl`
    if (!existsSync(f)) return
    const p = parseCwl(n, readFileSync(f, 'utf8'))
    seen.set(n, p)
    p.includes.forEach(visit)
  }
  names.forEach(visit)
  return [...seen.values()]
}

export default async function run(): Promise<number> {
  console.log('generic key families')
  const pkgs = load(['latex-document', 'tikz', 'pgfplots', 'tcolorbox', 'siunitx', 'hyperref', 'geometry', 'circuitikz', 'enumitem', 'listings', 'caption'])
  const byName = new Map(pkgs.map((p) => [p.name, p]))
  const { familyByTarget, styleTargets } = buildFamilies(pkgs, (n) => byName.get(n)?.includes ?? [])
  const has = (target: string, key: string): boolean => (familyByTarget.get(target) ?? []).some((k) => k.name === key)

  check('tcolorbox: colback valid in \\begin{tcolorbox}', has('\\begin{tcolorbox}', 'colback'))
  check('tcolorbox: \\tcbset shares the tcolorbox family', has('\\tcbset', 'colback'))
  check('tcolorbox family does not leak plot keys', !has('\\tcbset', 'xlabel'))
  check('siunitx: \\sisetup knows round-mode', has('\\sisetup', 'round-mode'))
  check('hyperref: \\hypersetup knows colorlinks', has('\\hypersetup', 'colorlinks'))
  check('geometry: package option margin', has('\\usepackage/geometry', 'margin'))
  check('enumitem: \\setlist knows leftmargin', has('\\setlist', 'leftmargin') || has('\\begin{itemize}', 'leftmargin'))
  check('listings: \\lstset knows language', has('\\lstset', 'language'))
  check('caption: \\captionsetup knows font', has('\\captionsetup', 'font'))
  check('circuitikz: package option siunitx', has('\\usepackage/circuitikz', 'siunitx'))
  check('plotting family inherits drawing keys (line width)', has('\\begin{axis}', 'line width'))
  check('drawing family does not inherit plot keys', !has('\\draw', 'xlabel'))
  check('pgfkeys families accept user styles', styleTargets.has('\\tikzset') && styleTargets.has('\\pgfplotsset'))
  check('non-pgfkeys families do not get user styles', !styleTargets.has('\\hypersetup'))

  console.log('keyval context for other packages')
  const t1 = keyvalContext('\\begin{tcolorbox}[colback=red!5, colfr', '')
  check('tcolorbox option list', t1?.target === '\\begin{tcolorbox}' && t1.prefix === 'colfr', t1)
  const t2 = keyvalContext('\\tcbset{mybox/.style={colback=', '')
  check('tcolorbox style value', t2?.target === '\\tcbset' && t2.chain[0] === 'mybox/.style' && t2.mode === 'value', t2)
  const t3 = keyvalContext('\\hypersetup{colorlinks=true, link', '')
  check('hypersetup keys', t3?.target === '\\hypersetup' && t3.prefix === 'link', t3)
  const t4 = keyvalContext('\\usepackage[margin=1in, ', ']{geometry}')
  check('geometry package options', t4?.target === '\\usepackage/geometry', t4)
  const t5 = keyvalContext('\\sisetup{round-mode=', '')
  check('sisetup value', t5?.target === '\\sisetup' && t5.key === 'round-mode', t5)
  return failures
}
