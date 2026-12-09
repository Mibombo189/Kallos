// Auto-install messages when the file is missing but a package of that name exists.
import { namedPackageMessage, parseMiktexInfo, parseTlmgrInfo } from '../src/main/pkginstall'

let failed = 0
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}`, detail ?? '')
  }
}

export default async function run(): Promise<number> {
  // Real output of: miktex packages info --template={id}|{isInstalled}|{runFiles} tikz-planets
  const planets = parseMiktexInfo('tikz-planets|false|texmf/tpm/packages/tikz-planets.tpm;texmf/tex/latex/tikz-planets/planets.sty\n')
  check('parse miktex info', planets?.id === 'tikz-planets' && planets.installed === false && planets.files.length === 2, planets)
  check('unknown package', parseMiktexInfo('\nSorry, but: The requested package is unknown.\n') === null)

  const m1 = namedPackageMessage('tikz-planets.sty', planets!, true)
  check('different file name: says what to load', m1.includes('Installed tikz-planets') && m1.includes('\\usepackage{planets}') && m1.includes('tikz-planets.sty'), m1)
  const m2 = namedPackageMessage('tikz-planets.sty', { ...planets!, installed: true }, false)
  check('already installed', m2.startsWith('tikz-planets is installed') && m2.includes('\\usepackage{planets}'), m2)

  const lua = parseMiktexInfo('lua-uca|false|texmf/tpm/packages/lua-uca.tpm;texmf/tex/support/lua-uca/lua-uca-ducet.lua;texmf/tex/support/lua-uca/lua-uca-collator.lua')!
  const m3 = namedPackageMessage('lua-uca.sty', lua, true)
  check('no LaTeX file: explains why', m3.includes('no LaTeX package or class file') && m3.includes('.lua'), m3)

  const cls = { id: 'acmart', installed: true, files: ['tex/latex/acmart/acmart.cls'] }
  check('package name used for a class', namedPackageMessage('acmart-x.sty', cls, false).includes('\\documentclass{acmart}'))

  const tl = parseTlmgrInfo('package:     tikz-planets\ncategory:    Package\ninstalled:   No\nrun files:\n  texmf-dist/tex/latex/tikz-planets/planets.sty\n')
  check('parse tlmgr info', tl?.id === 'tikz-planets' && !tl.installed && tl.files[0]?.endsWith('planets.sty'), tl)
  return failed
}
