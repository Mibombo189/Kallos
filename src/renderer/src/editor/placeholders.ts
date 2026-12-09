// What an argument placeholder can hold, by convention rather than by package:
//
//  - a file family: the placeholder "beamertheme" (or "beamer color theme") is the
//    start of file names beamertheme<X>.sty / beamertheme<X>.cwl, so each <X> is a
//    value. The package that defines the command confirms the family: its source
//    builds file names from the stem and its folder holds such files (a plain prefix
//    match on completion-file names is noise: "tikz", "mat", "font" all prefix dozens
//    of unrelated files; see docs/completion-audit.md);
//  - values named by keyval blocks "#keyvals:\cmd/<X>" (polyglossia's languages,
//    beamer themes once their completion file is loaded).

/** Letters of an argument placeholder, lower case: "beamer color theme" -> "beamercolortheme". */
export function placeholderStem(arg: string): string {
  return arg
    .replace(/%<|%>/g, '')
    .replace(/%\w+/g, '')
    .replace(/[^A-Za-z]/g, '')
    .toLowerCase()
}

const MEMBER = /^[A-Za-z][\w.-]*$/

/** <X> for each name "<stem><X>" (case of the stem ignored, <X> kept as written). */
function suffixes(stem: string, names: Iterable<string>): string[] {
  const out: string[] = []
  for (const n of names) {
    if (n.length <= stem.length || n.slice(0, stem.length).toLowerCase() !== stem) continue
    const x = n.slice(stem.length)
    if (MEMBER.test(x)) out.push(x)
  }
  return out
}

/** The folder of the package that defines a command (main/tex.ts packageFolder). */
export interface PackageFolder {
  /** Other TeX files there, names without extension. */
  files: readonly string[]
  /** Words the package's source builds file names from (latexScan fileNameStems). */
  stems: readonly string[]
}

/**
 * Values of a file family "<stem><X>": the package's source builds file names from the
 * stem and its folder holds two or more such files. Completion-file names then add
 * members that are not installed.
 * shortcut: a family with a single installed file is not recognised (one sibling such as nameref is not a family).
 */
export function familyValues(stem: string, folder: PackageFolder, cwls: Iterable<string>): string[] {
  if (stem.length < 4 || !folder.stems.includes(stem)) return []
  const fromTree = suffixes(stem, folder.files)
  if (fromTree.length < 2) return []
  const seen = new Map<string, string>()
  for (const x of [...fromTree, ...suffixes(stem, cwls)]) if (!seen.has(x.toLowerCase())) seen.set(x.toLowerCase(), x)
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
}

/** Names by their lower-case form, for familyMember. */
export function nameIndex(names: Iterable<string>): Map<string, string> {
  return new Map([...names].map((n) => [n.toLowerCase(), n]))
}

/** The completion file of family member `value` ("beamertheme" + "madrid" -> "beamerthemeMadrid"). */
export function familyMember(stem: string, value: string, index: ReadonlyMap<string, string>): string | undefined {
  return index.get((stem + value).toLowerCase())
}

/** Values named by keyval targets "\cmd/<X>". */
export function targetValues(cmd: string, targets: Iterable<string>): string[] {
  const out = new Set<string>()
  const head = cmd + '/'
  for (const t of targets) if (t.startsWith(head) && t.length > head.length) out.add(t.slice(head.length))
  return [...out].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
}
