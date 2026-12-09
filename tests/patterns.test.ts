// Part B: generic completion patterns found by scripts/cwl-audit.mjs. One block per
// pattern class; none of them names a package in the code under test.
import { familyMember, familyValues, nameIndex, placeholderStem, targetValues } from '../src/renderer/src/editor/placeholders'
import { keyvalContext } from '../src/renderer/src/editor/keyvals'
import { fileNameStems, scanLibraryRefs } from '../src/shared/latexScan'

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
  console.log('placeholder stems')
  check('one word', placeholderStem('beamertheme') === 'beamertheme')
  check('words joined, lower case', placeholderStem('beamer color theme') === 'beamercolortheme', placeholderStem('beamer color theme'))
  check('snippet marks dropped', placeholderStem('%<library%>') === 'library')
  check('%-types dropped', placeholderStem('options%keyvals') === 'options')

  console.log('file-name stems in a package source')
  const beamerSrc = '\\def\\beamer@calltheme#1#2#3{\\usepackage[{#1}]{#3\\beamer@themename}}\n\\newrobustcmd*\\usetheme[2][]{\\beamer@calltheme{#1}{#2}{beamertheme}}\n\\newrobustcmd*\\usecolortheme[2][]{\\beamer@calltheme{#1}{#2}{beamercolortheme}}'
  const stems = fileNameStems(beamerSrc)
  check('stems handed to a loader macro', stems.has('beamertheme') && stems.has('beamercolortheme'), [...stems])
  check('a longer stem does not confirm its prefix', !stems.has('beamercolor'))
  check('name built with a macro inside \\input', fileNameStems('\\input{tikzlibrary\\pgf@temp.code.tex}').has('tikzlibrary'))
  check('name built with a parameter', fileNameStems('\\def\\x#1{\\input pgfplotslibrary#1.code.tex}').has('pgfplotslibrary'))
  check('a file loaded as itself is not a stem', !fileNameStems('\\RequirePackage{color}\\RequirePackage[table]{xcolor}').has('color'))

  console.log('file families (theme families)')
  // TeX files next to the package that defines the command (its own file left out), the
  // stems its source builds file names from, and the completion files.
  const folder = { files: ['beamerthemeMadrid', 'beamerthemeWarsaw', 'beamercolorthemebeaver', 'beamercolorthemecrane'], stems: ['beamertheme', 'beamercolortheme'] }
  const cwls = ['beamerthemeMadrid', 'beamerthemeAlbi', 'beamerthemeWarsaw', 'tikz', 'tikzlibrarycalc']
  check('family from the TeX files and the completion files', same(familyValues('beamertheme', folder, cwls), ['Albi', 'Madrid', 'Warsaw']), familyValues('beamertheme', folder, cwls))
  check('family that has only TeX files', same(familyValues('beamercolortheme', folder, cwls), ['beaver', 'crane']), familyValues('beamercolortheme', folder, cwls))
  check('prefix of a family the source names is not a family', same(familyValues('beamercolor', folder, cwls), []))
  check('no TeX file of the family: no values, whatever the completion files say', same(familyValues('tikz', { files: ['chemarrow', 'chemmacros'], stems: ['tikz'] }, cwls), []))
  check('files without the source naming the stem: no family', same(familyValues('font', { files: ['fontspec-luatex', 'fontspec-xetex'], stems: [] }, []), []))
  check('one sibling file is not a family', same(familyValues('name', { files: ['nameref'], stems: ['name'] }, []), []))
  check('short stems never form a family', same(familyValues('tex', { files: ['texfoo', 'texbar'], stems: ['tex'] }, []), []))

  console.log('library families')
  const lib = familyValues('tikzlibrary', { files: ['tikzlibrarycalc', 'tikzlibrarypositioning'], stems: ['tikzlibrary'] }, ['tikzlibrarycalc', 'tikzlibrarydecorations.pathmorphing'])
  check('library names, dotted names kept', same(lib, ['calc', 'decorations.pathmorphing', 'positioning']), lib)
  check(
    'library loads in the document',
    same(scanLibraryRefs('\\usetikzlibrary{calc, positioning}\\UseTblrLibrary{booktabs}'), [
      ['tikz', 'calc', '\\usetikzlibrary'],
      ['tikz', 'positioning', '\\usetikzlibrary'],
      ['tblr', 'booktabs', '\\UseTblrLibrary']
    ]),
    scanLibraryRefs('\\usetikzlibrary{calc, positioning}\\UseTblrLibrary{booktabs}')
  )
  const idx = nameIndex(['beamerthemeMadrid', 'beamerthemeWarsaw'])
  check('the completion file of a chosen member', familyMember('beamertheme', 'madrid', idx) === 'beamerthemeMadrid')
  check('no completion file: nothing to load', familyMember('beamertheme', 'Nowhere', idx) === undefined)

  console.log('values named by \\cmd/<value> blocks')
  const targets = ['\\setdefaultlanguage/german', '\\setdefaultlanguage/french', '\\setotherlanguage/german', '\\usetheme/Madrid', '\\setdefaultlanguage', '\\begin{axis}']
  check('values of one command', same(targetValues('\\setdefaultlanguage', targets), ['french', 'german']), targetValues('\\setdefaultlanguage', targets))
  check('a longer command name is another command', same(targetValues('\\set', targets), []))

  console.log('\\cmd/<value> keyval targets')
  const kv = (b: string, a: string): ReturnType<typeof keyvalContext> => keyvalContext(b, a)
  const lang = kv('\\setdefaultlanguage[', ']{german}')
  check('options of a named value', lang?.target === '\\setdefaultlanguage/german' && lang?.alt === '\\setdefaultlanguage', lang)
  const theme = kv('\\documentclass{beamer}\n\\usetheme[sec', ']{Madrid}')
  check('theme options, typed prefix', theme?.target === '\\usetheme/Madrid' && theme.prefix === 'sec' && theme.mode === 'key', theme)
  const multi = kv('\\usetheme[', ']{Madrid,Warsaw}')
  check('first value of a list', multi?.target === '\\usetheme/Madrid', multi)
  const pkg = kv('\\usepackage[', ']{circuitikz}')
  check('package options unchanged', pkg?.target === '\\usepackage/circuitikz' && pkg.alt === undefined, pkg)
  const req = kv('\\RequirePackage[', ']{xcolor}')
  check('\\RequirePackage options read as \\usepackage', req?.target === '\\usepackage/xcolor', req)
  const gfx = kv('\\includegraphics[width=', ']{fig.png}')
  check('falls back to the command (alt)', gfx?.target === '\\includegraphics/fig.png' && gfx.alt === '\\includegraphics' && gfx.mode === 'value' && gfx.key === 'width', gfx)
  const env = kv('\\begin{otherlanguage}[var', ']{greek}\n')
  check('environment options of a named value', env?.target === '\\begin{otherlanguage}/greek' && env.alt === '\\begin{otherlanguage}' && env.prefix === 'var', env)
  const plainEnv = kv('\\begin{axis}[xmin=0, ', ']\n\\addplot {x};')
  check('environment without a {value}: the environment', plainEnv?.target === '\\begin{axis}' && plainEnv.alt === undefined, plainEnv)
  const node = kv('\\node[dra', '] at (0,0) {};')
  check('no {value} after the options: the command', node?.target === '\\node' && node.alt === undefined, node)

  console.log('nested and multi-group values')
  const cm = kv('\\pgfplotsset{colormap={mymap}{rgb=(1,0,0) ', '}}')
  check('second group of key={a}{b}', cm?.target === '\\pgfplotsset' && same(cm.chain, ['colormap']) && same(cm.chainGroups, [1]), cm)
  const nested = kv('\\begin{axis}[legend style={at={(0.5,-0.1)}, anch', '}]')
  check('key inside a style value', nested?.target === '\\begin{axis}' && same(nested.chain, ['legend style']) && same(nested.chainGroups, [0]) && nested.prefix === 'anch', nested)
  const deep = kv('\\tikzset{wire/.style={every node/.style={fo', '}}}')
  check('two levels of styles', deep?.target === '\\tikzset' && same(deep.chain, ['wire/.style', 'every node/.style']), deep)

  return failed
}
