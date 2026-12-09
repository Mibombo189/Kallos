// Audit of the completion-file corpus (resources/completion): which argument
// placeholders name a family of files, which #keyvals target forms exist, and how
// often #ifOption / #include / multi-group values appear. Writes
// docs/completion-audit.md. Usage: node scripts/cwl-audit.mjs [--json]
//
// Plain regular expressions on purpose: the numbers should not depend on the
// parser they are meant to check.

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { basename, dirname, join } from 'path'
import { execFileSync } from 'child_process'

const DIR = 'resources/completion'
const files = readdirSync(DIR).filter((f) => f.endsWith('.cwl'))
const names = files.map((f) => f.slice(0, -4))
const lower = names.map((n) => n.toLowerCase())

/** Same rule as the editor (src/renderer/src/editor/placeholders.ts): letters of the placeholder, lower case. */
const stemOf = (arg) =>
  arg
    .replace(/%<|%>/g, '')
    .replace(/%\w+/g, '')
    .replace(/[^A-Za-z]/g, '')
    .toLowerCase()

const family = (stem) => names.filter((n, i) => lower[i].startsWith(stem) && n.length > stem.length && /^[A-Za-z][\w.-]*$/.test(n.slice(stem.length)))

const placeholders = new Map() // stem -> { uses, cwls:Set, cmds:Set, raw:Set }
const targets = new Map() // form -> { n, cwls:Set, examples:Set }
const valueTargets = new Map() // "\cmd" -> Set(values) from "\cmd/X" targets
const counts = { ifOption: new Set(), include: new Set(), multiGroup: new Set(), keyvalsArg: new Set(), envArgTargets: new Set() }

const addTarget = (form, cwl, ex) => {
  const t = targets.get(form) ?? { n: 0, cwls: new Set(), examples: new Set() }
  t.n++
  t.cwls.add(cwl)
  if (t.examples.size < (form === 'other' ? 8 : 3)) t.examples.add(ex)
  targets.set(form, t)
}

for (const f of files) {
  const cwl = f.slice(0, -4)
  const text = readFileSync(join(DIR, f), 'utf8')
  let inKeyvals = false
  for (const line of text.split(/\r?\n/)) {
    if (/^#ifOption:/.test(line)) counts.ifOption.add(cwl)
    if (/^#include:/.test(line)) counts.include.add(cwl)
    if (/^#keyvals:/.test(line)) {
      inKeyvals = true
      for (const raw of line.slice(9).split(',')) {
        const t = raw.replace(/#.*$/, '').trim()
        if (!t) continue
        let m
        if ((m = /^\\(usepackage|documentclass)\/(.+)$/.exec(t))) addTarget(`\\${m[1]}/<name>`, cwl, t)
        else if ((m = /^\\begin\{([^}]+)\}\/(.+)$/.exec(t))) {
          addTarget('\\begin{env}/<value>', cwl, t)
          counts.envArgTargets.add(cwl)
        } else if ((m = /^\\begin\{[^}]+\}$/.exec(t))) addTarget('\\begin{env}', cwl, t)
        else if ((m = /^(\\[A-Za-z@]+\*?)\/(.+)$/.exec(t))) {
          addTarget('\\cmd/<value>', cwl, t)
          const s = valueTargets.get(m[1]) ?? new Set()
          s.add(m[2])
          valueTargets.set(m[1], s)
        } else if (/^\\[A-Za-z@]+\*?$/.test(t)) addTarget('\\cmd', cwl, t)
        else addTarget('other', cwl, t)
      }
      continue
    }
    if (/^#endkeyvals/.test(line)) {
      inKeyvals = false
      continue
    }
    if (inKeyvals) {
      if (/=\{[^}]*\}\{/.test(line)) counts.multiGroup.add(cwl)
      continue
    }
    if (!line.startsWith('\\') || line.startsWith('\\begin{') || line.startsWith('\\end{')) continue
    const m = /^(\\[A-Za-z@]+\*?)/.exec(line)
    if (!m) continue
    const sig = line.replace(/#[^{}[\]]*$/, '')
    for (const g of sig.slice(m[1].length).matchAll(/\{([^{}]*)\}/g)) {
      const arg = g[1]
      if (/%keyvals\b/.test(arg)) counts.keyvalsArg.add(cwl)
      const stem = stemOf(arg)
      if (stem.length < 3) continue
      const p = placeholders.get(stem) ?? { uses: 0, cwls: new Set(), cmds: new Set(), raw: new Set() }
      p.uses++
      p.cwls.add(cwl)
      if (p.cmds.size < 4) p.cmds.add(m[1])
      if (p.raw.size < 3) p.raw.add(arg)
      placeholders.set(stem, p)
    }
  }
}

// Placeholders whose stem names a family of completion files.
const familyRows = [...placeholders]
  .map(([stem, p]) => ({ stem, ...p, members: family(stem) }))
  .filter((r) => r.members.length >= 2)
  .sort((a, b) => b.members.length - a.members.length)

// ---- The installed TeX tree: which placeholders really name a family of files next to the
// package that defines the command (the rule of src/renderer/src/editor/placeholders.ts and
// main/tex.ts packageFolder). KPSEWHICH=<path to kpsewhich> or kpsewhich on PATH.
const kpse = process.env.KPSEWHICH || 'kpsewhich'
let miktex = false
let treeOk = true
try {
  miktex = /MiKTeX/i.test(execFileSync(kpse, ['--version'], { encoding: 'utf8' }))
} catch {
  treeOk = false
}
const dirOf = new Map() // cwl name -> folder of its .sty/.cls
if (treeOk) {
  const fileOf = (cwl) => (cwl.startsWith('class-') ? cwl.slice(6) + '.cls' : cwl + '.sty')
  const wanted = [...new Set([...placeholders.values()].flatMap((p) => [...p.cwls]))]
  const byFile = new Map(wanted.map((c) => [fileOf(c).toLowerCase(), c]))
  const list = [...byFile.keys()]
  for (let i = 0; i < list.length; i += 150) {
    let out = ''
    try {
      // Lookups must never install anything.
      out = execFileSync(kpse, [...(miktex ? ['--miktex-disable-installer'] : []), ...list.slice(i, i + 150)], { encoding: 'utf8', maxBuffer: 1 << 24 })
    } catch (e) {
      out = e.stdout?.toString() ?? '' // exit code 1 when some names are missing
    }
    for (const p of out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      const c = byFile.get(basename(p).toLowerCase())
      if (c) dirOf.set(c, dirname(p))
    }
  }
}
const listing = new Map()
function treeNames(dir) {
  if (listing.has(dir)) return listing.get(dir)
  const names = []
  const walk = (d, depth) => {
    let entries = []
    try {
      entries = readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (names.length >= 5000) return
      if (e.isDirectory()) depth < 3 && walk(join(d, e.name), depth + 1)
      else {
        const m = /^(.+?)(?:\.code)?\.(sty|tex)$/.exec(e.name)
        if (m) names.push(m[1])
      }
    }
  }
  walk(dir, 0)
  listing.set(dir, names)
  return names
}
const suffixesOf = (stem, list) => list.filter((n) => n.length > stem.length && n.slice(0, stem.length).toLowerCase() === stem && /^[A-Za-z][\w.-]*$/.test(n.slice(stem.length))).map((n) => n.slice(stem.length))
/** Same rule as src/shared/latexScan.ts fileNameStems: words the source builds file names from. */
function fileNameStems(source) {
  const out = new Set()
  const re = /(\\(?:usepackage|RequirePackage|input|include|LoadClass|InputIfFileExists|IfFileExists)\s*(?:\[[^\]]*\]\s*)?)?[{\s]([A-Za-z]{4,})(?=(\}|#\d|\\[A-Za-z@]))/g
  for (const m of source.matchAll(re)) if (m[3] !== '}' || !m[1]) out.add(m[2].toLowerCase())
  return out
}
const fileOf = (cwl) => (cwl.startsWith('class-') ? cwl.slice(6) + '.cls' : cwl + '.sty')
const stemCache = new Map()
const stemsOf = (cwl) => {
  if (!stemCache.has(cwl)) {
    let s = new Set()
    try {
      s = fileNameStems(readFileSync(join(dirOf.get(cwl), fileOf(cwl)), 'latin1'))
    } catch {}
    stemCache.set(cwl, s)
  }
  return stemCache.get(cwl)
}
// The editor's rule (placeholders.ts familyValues): the folder holds two or more family files
// other than the package itself, and the package's source builds file names from the stem.
const confirmedRows = []
const treeOnlyRows = []
for (const [stem, p] of placeholders) {
  if (stem.length < 4) continue
  const tree = new Set()
  let built = false
  for (const c of p.cwls) {
    if (!dirOf.has(c)) continue
    const own = fileOf(c).replace(/\.\w+$/, '')
    const members = suffixesOf(stem, treeNames(dirOf.get(c)).filter((n) => n !== own))
    if (!members.length) continue
    members.forEach((x) => tree.add(x))
    built ||= members.length >= 2 && stemsOf(c).has(stem)
  }
  if (!tree.size) continue
  const r = { stem, cmds: [...p.cmds], cwls: [...p.cwls], tree: [...tree], cwlMembers: family(stem).length }
  ;(built ? confirmedRows : treeOnlyRows).push(r)
}
treeOnlyRows.sort((a, b) => b.tree.length - a.tree.length)
confirmedRows.sort((a, b) => b.tree.length - a.tree.length)

// Placeholders whose command has "\cmd/<value>" keyval blocks: the values are named by the targets.
const valueRows = [...valueTargets].map(([cmd, vals]) => ({ cmd, values: [...vals] })).sort((a, b) => b.values.length - a.values.length)

// File-name conventions in the corpus (what families look like).
const conv = new Map()
for (const n of names) {
  let m
  const k = (m = /^([a-z]+?)library[A-Za-z]/.exec(n))
    ? '<x>library<name>'
    : (m = /^([a-z]+?)theme[A-Za-z]/i.exec(n))
      ? '<x>theme<name>'
      : /^class-/.test(n)
        ? 'class-<name>'
        : /^[a-z]+-[a-z]/.test(n)
          ? '<pkg>-<part>'
          : null
  if (k) conv.set(k, (conv.get(k) ?? 0) + 1)
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ familyRows: familyRows.map((r) => ({ stem: r.stem, members: r.members.length, cmds: [...r.cmds] })), confirmedRows, valueRows }, null, 1))
  process.exit(0)
}
const tf = (form) => targets.get(form) ?? { n: 0, cwls: new Set() }
const cwlsOf = (rows) => new Set(rows.flatMap((r) => r.cwls)).size

const md = []
md.push('# Completion-file audit', '', `Generated by \`node scripts/cwl-audit.mjs\` from ${files.length} completion files in \`${DIR}\`.`, '')
md.push('## #keyvals target forms', '', '| Form | Blocks | Completion files | Examples |', '|---|---|---|---|')
for (const [form, t] of [...targets].sort((a, b) => b[1].n - a[1].n)) md.push(`| \`${form}\` | ${t.n} | ${t.cwls.size} | ${[...t.examples].map((e) => '`' + e + '`').join(', ')} |`)
md.push('', '## Other directives', '', '| Pattern | Completion files |', '|---|---|')
md.push(`| \`#ifOption:\` (keys or commands that need a package option) | ${counts.ifOption.size} |`)
md.push(`| \`#include:\` (completion file pulls in another) | ${counts.include.size} |`)
md.push(`| \`%keyvals\` argument (key=value list in braces) | ${counts.keyvalsArg.size} |`)
md.push(`| Multi-group key values \`key={a}{b}\` | ${counts.multiGroup.size} |`)
md.push(`| Environment options that depend on an argument (\`\\begin{env}/<value>\`) | ${counts.envArgTargets.size} |`)
md.push('', '## File-name conventions', '', '| Convention | Completion files |', '|---|---|')
for (const [k, n] of [...conv].sort((a, b) => b[1] - a[1])) md.push(`| \`${k}\` | ${n} |`)
md.push('', '## Placeholders that name a family of files', '')
md.push(
  `By completion-file names alone, ${familyRows.length} placeholder stems start two or more file names, almost all by accident: ` +
    familyRows.slice(0, 6).map((r) => `\`${r.stem}\` (${r.members.length} files)`).join(', ') +
    '. So the editor only accepts a family when (1) the folder of the package that defines the command holds two or more files `<p><X>` besides the package itself and (2) that package\'s source builds file names from `<p>` (`{beamertheme}` handed to a loader, `tikzlibrary\\pgf@temp`, `tcb#1`), not merely loading `<p>.sty`:',
  ''
)
if (!treeOk) md.push('_No kpsewhich found: TeX-tree check skipped (set KPSEWHICH)._', '')
md.push('| Placeholder stem | Commands | TeX files in the family | Completion files in the family | Examples |', '|---|---|---|---|---|')
for (const r of confirmedRows) md.push(`| \`${r.stem}\` | ${r.cmds.map((c) => '`' + c + '`').join(' ')} | ${r.tree.length} | ${r.cwlMembers} | ${r.tree.slice(0, 5).join(', ')} |`)
md.push('', `Rejected although the folder has matching files (one file only, or the source never builds names from the stem): ${treeOnlyRows.map((r) => `\`${r.stem}\` (${r.tree.slice(0, 3).join(', ')})`).join(', ') || 'none'}.`)
md.push('', '## Commands whose argument values are named by `\\cmd/<value>` keyval blocks', '')
md.push('| Command | Values named | Examples |', '|---|---|---|')
for (const r of valueRows.slice(0, 60)) md.push(`| \`${r.cmd}\` | ${r.values.length} | ${r.values.slice(0, 5).join(', ')} |`)

md.push('', '## Pattern table', '', '| Pattern | Affects | Handled by |', '|---|---|---|')
const row = (p, a, h) => md.push(`| ${p} | ${a} | ${h} |`)
row('`#keyvals:\\cmd` and `\\begin{env}` option lists', `${tf('\\cmd').cwls.size + tf('\\begin{env}').cwls.size} files`, 'existing keyval engine (keyvals.ts, completion.ts)')
row('`\\usepackage/<pkg>`, `\\documentclass/<cls>` option lists', `${tf('\\usepackage/<name>').cwls.size + tf('\\documentclass/<name>').cwls.size} files`, 'existing (keyvals.ts)')
row('`\\cmd/<value>` options of a named value (`\\usetheme[..]{Madrid}`)', `${tf('\\cmd/<value>').n} blocks, ${tf('\\cmd/<value>').cwls.size} files`, '**new**: keyvals.ts targets `\\cmd/<value>`, falls back to `\\cmd`')
row('`\\begin{env}/<value>` options of an environment argument', `${tf('\\begin{env}/<value>').n} blocks, ${tf('\\begin{env}/<value>').cwls.size} files`, '**new**: same rule for environments')
row('`\\cmd/<value>` targets as the values of the argument', `${valueRows.length} commands`, '**new**: placeholders.ts `targetValues`')
row('Placeholder names a file family `<p><X>` (TeX tree confirms)', `${confirmedRows.length} placeholders in ${cwlsOf(confirmedRows)} file(s)`, '**new**: placeholders.ts `familyValues`, main `packageFolder`; chosen member\'s completion file loaded lazily')
row('Placeholder prefix-matches unrelated file names', `${familyRows.filter((r) => !confirmedRows.some((c) => c.stem === r.stem)).length} stems by name, ${treeOnlyRows.length} also in the folder`, 'rejected: no family file next to the package, or its source never builds file names from the placeholder')
row('`<x>library<name>` files (`\\usetikzlibrary`, `\\UseTblrLibrary`, ...)', `${conv.get('<x>library<name>') ?? 0} files`, 'existing: latexScan `scanLibraryRefs` + completion `libraryCwls`; library names via the loader\'s `%keyvals` list')
row('`#ifOption:` keys/commands that need a package option', `${counts.ifOption.size} files`, 'existing (cwl.ts, completion `rebuildActive`)')
row('`#include:` completion file pulls in another', `${counts.include.size} files`, 'existing (completion `loadPkg`)')
row('`%keyvals` argument in braces', `${counts.keyvalsArg.size} files`, 'existing keyval engine')
row('Multi-group values `key={a}{b}`', `${counts.multiGroup.size} files`, 'existing: keyvals.ts `chainGroups`; later groups from the package sources (srcindex)')
row('Target names with digits or `+` (`\\addplot3`, `\\addplot+`)', `${tf('other').n} blocks, ${tf('other').cwls.size} files`, 'existing (keyvals.ts `ownerOf`)')
row('Missing or incomplete completion file', 'any package', 'existing: main/srcindex.ts reads `\\DeclareOption`, `\\define@key`, pgfkeys, l3keys, xparse signatures')
md.push(
  '',
  'Not handled: a family in a later argument than the first (the project index records the first `{argument}` of a call); a family whose files live outside the defining package\'s folder; values of an environment\'s own argument (`\\begin{otherlanguage}{<value>}`) are not offered (its options are).'
)
mkdirSync('docs', { recursive: true })
writeFileSync('docs/completion-audit.md', md.join('\n') + '\n')
console.log(`wrote docs/completion-audit.md: ${targets.size} target forms, ${confirmedRows.length} confirmed family placeholders (of ${familyRows.length} name-only candidates), ${valueRows.length} value-target commands`)
