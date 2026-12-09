// Parser for TeXstudio completion word lists (.cwl).
// Format reference: TeXstudio manual, "Description of the cwl format".

export interface CwlCommand {
  /** e.g. "\\addplot" or "\\begin" */
  name: string
  /** Display form, e.g. "\\addplot[options]{input data}" */
  signature: string
  /** Monaco snippet */
  snippet: string
  /** For \begin{env} entries */
  env?: string
  /** Only valid inside these environments */
  onlyIn?: string[]
  math: boolean
  unusual: boolean
  pkg: string
  /** Only when the package was loaded with this option (#ifOption block). */
  opt?: string
  /** Raw {…} arguments with their markers, e.g. ["name%specialDef", "model", "color-spec"]. */
  args: string[]
  /** Classification after "#": "r" reference, "c"/"C" citation, "i" include, "b" bibliography, "s#%color" definer, "N" environment definer… */
  cls: string
}

export interface CwlKey {
  name: string
  choices?: string[]
  special?: string // e.g. "color"
  placeholder?: string
  length?: boolean
  /** Value is itself a key list, e.g. "legend style={%<options%>}" */
  takesOptions?: boolean
  /** Key may be given without "=" (flag) */
  flag: boolean
  pkg: string
}

export interface CwlKeyvalBlock {
  targets: string[]
  keys: CwlKey[]
  opt?: string
}

export interface CwlPackage {
  name: string
  includes: string[]
  /** Includes inside "#ifOption:opt" blocks. */
  optIncludes: { opt: string; name: string }[]
  commands: CwlCommand[]
  keyvals: CwlKeyvalBlock[]
  /** Names for special lists declared directly in this cwl ("red#B" is a colour). */
  specials: Record<string, string[]>
  /** The same inside "#ifOption:opt" blocks. */
  optSpecials: { opt: string; kind: string; name: string }[]
}

/** Special-list letters of the cwl format. */
const SPECIAL_LETTER: Record<string, string> = { B: 'color' }

const escSnippet = (s: string): string => s.replace(/[\\$}]/g, '\\$&')

/** Strip TeXstudio argument suffixes: "options%keyvals" -> "options", "%<num%:translatable%>" -> "num". */
function cleanArg(a: string): string {
  return a
    .replace(/%<|%>/g, '')
    .replace(/%:[\w-]+/g, '')
    .replace(/%(keyvals|plain|text|title|l|ref|labeldef|special\w*|todo|file|cmd|definition|envname|formula|URL|bibid|keylists|imagefile|short title|translatable)\b/g, '')
    .replace(/%\w+/g, '')
    .trim()
}

/** Convert a cwl command signature into a Monaco snippet (without the env body). */
export function toSnippet(sig: string, startIndex = 1): { snippet: string; next: number } {
  let n = startIndex
  let out = ''
  let i = 0
  const closers: Record<string, string> = { '{': '}', '[': ']', '(': ')', '<': '>' }
  while (i < sig.length) {
    const ch = sig[i]
    if (sig.startsWith('%|', i)) {
      out += '$0'
      i += 2
      continue
    }
    if (sig.startsWith('%\\', i)) {
      out += '\n'
      i += 2
      continue
    }
    if (sig.startsWith('%<', i)) {
      const end = sig.indexOf('%>', i + 2)
      if (end > 0) {
        const name = cleanArg(sig.slice(i + 2, end)) || 'arg'
        out += `\${${n++}:${escSnippet(name)}}`
        i = end + 2
        continue
      }
    }
    // Argument groups directly following the command name or another group.
    if ((ch === '{' || ch === '[' || (ch === '(' && /[\w*)\]}]$/.test(sig.slice(0, i)))) && i > 0) {
      const close = closers[ch]
      let depth = 0
      let j = i
      for (; j < sig.length; j++) {
        if (sig[j] === ch) depth++
        else if (sig[j] === close) {
          depth--
          if (depth === 0) break
        }
      }
      if (j < sig.length) {
        const inner = sig.slice(i + 1, j)
        if (inner.includes('%<') || inner.includes('%|')) {
          // Nested placeholders: recurse.
          const r = toSnippet(inner, n)
          n = r.next
          out += ch + r.snippet + close
        } else {
          const name = cleanArg(inner)
          out += ch + (name ? `\${${n++}:${escSnippet(name)}}` : `\${${n++}}`) + close
        }
        i = j + 1
        continue
      }
    }
    out += escSnippet(ch)
    i++
  }
  return { snippet: out, next: n }
}

function displaySig(sig: string): string {
  return sig
    .replace(/%<|%>/g, '')
    .replace(/%\|/g, '')
    .replace(/%\\/g, ' ')
    .replace(/%:[\w-]+/g, '')
    .replace(/%(keyvals|plain|text|title|l|ref|labeldef|special\w*|todo|file|cmd|definition|envname|formula|URL|bibid|keylists|imagefile|translatable)\b/g, '')
}

function parseKey(line: string, pkg: string): CwlKey | null {
  // Greedy name: a lazy match would stop after the first character.
  const m = /^([^=#]+)(=?)(.*)$/.exec(line)
  if (!m) return null
  const name = m[1].trim()
  if (!name || name.startsWith('%')) return null
  const hasEq = m[2] === '='
  const rest = m[3]
  const key: CwlKey = { name, flag: !hasEq, pkg }
  if (!hasEq) {
    // "key#true,false": optional choices for a flag key
    if (rest.startsWith('#')) key.choices = rest.slice(1).split(',').map((s) => s.trim()).filter(Boolean)
    return key
  }
  if (rest.startsWith('##')) {
    if (rest[2] === 'L') key.length = true
    return key
  }
  if (rest.startsWith('#%')) {
    key.special = rest.slice(2).trim()
    return key
  }
  if (rest.startsWith('#')) {
    key.choices = rest
      .slice(1)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    // "#%color" mixed in a list
    const sp = key.choices.find((c) => c.startsWith('%'))
    if (sp) {
      key.special = sp.slice(1)
      key.choices = key.choices.filter((c) => !c.startsWith('%'))
    }
    return key
  }
  const ph = /%<([^%]*)%>/.exec(rest)
  if (ph) key.placeholder = ph[1]
  if (/^\{%<[^%]*(options|keys|style|key-value|clés)[^%]*%>\}/i.test(rest)) key.takesOptions = true
  return key
}

export function parseCwl(name: string, text: string): CwlPackage {
  const pkg: CwlPackage = { name, includes: [], optIncludes: [], commands: [], keyvals: [], specials: {}, optSpecials: [] }
  let block: CwlKeyvalBlock | null = null
  let opt: string | undefined
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '')
    if (!line) continue
    if (line.startsWith('#ifOption:')) {
      opt = line.slice(10).trim().replace(/=.*$/, '')
      continue
    }
    if (line.startsWith('#endif')) {
      opt = undefined
      continue
    }
    if (line.startsWith('#include:')) {
      if (opt) pkg.optIncludes.push({ opt, name: line.slice(9).trim() })
      else pkg.includes.push(line.slice(9).trim())
      continue
    }
    if (line.startsWith('#keyvals:')) {
      const targets = line
        .slice(9)
        .split(',')
        .map((t) => t.replace(/#.*$/, '').trim())
        .filter(Boolean)
      block = { targets, keys: [], opt }
      pkg.keyvals.push(block)
      continue
    }
    if (line.startsWith('#endkeyvals')) {
      block = null
      continue
    }
    if (block) {
      if (line.startsWith('#')) continue
      const k = parseKey(line, name)
      if (k) block.keys.push(k)
      continue
    }
    if (line.startsWith('#')) continue
    if (!line.startsWith('\\')) {
      // "red#B": a name of a special list.
      const sp = /^([^\\#][^#]*)#([A-Z])$/.exec(line)
      const kind = sp && SPECIAL_LETTER[sp[2]]
      if (kind) {
        if (opt) pkg.optSpecials.push({ opt, kind, name: sp[1].trim() })
        else (pkg.specials[kind] ??= []).push(sp[1].trim())
      }
      continue
    }

    const hash = line.indexOf('#')
    const sig = hash >= 0 ? line.slice(0, hash) : line
    const cls = hash >= 0 ? line.slice(hash + 1) : ''
    const nm = /^\\([a-zA-Z@]+\*?|.)/.exec(sig)
    if (!nm) continue
    const cmdName = '\\' + nm[1]
    if (cmdName === '\\end') continue
    const slash = cls.indexOf('/')
    const flags = (slash >= 0 ? cls.slice(0, slash) : cls).split('#')[0]
    if (flags.includes('S')) continue // hidden from the completer
    const onlyIn = slash >= 0 ? cls.slice(slash + 1).split(/[,#]/)[0].split(',').filter(Boolean) : undefined
    const cmd: CwlCommand = {
      name: cmdName,
      signature: displaySig(sig),
      snippet: '',
      onlyIn: onlyIn && onlyIn.length ? onlyIn : undefined,
      math: /(^|[^\\])m/.test(flags) && !flags.startsWith('\\'),
      unusual: flags.includes('*'),
      pkg: name,
      opt,
      args: [...sig.matchAll(/\{([^{}]*)\}/g)].map((a) => a[1]).slice(cmdName === '\\begin' ? 1 : 0),
      cls
    }
    if (cmdName === '\\begin') {
      const em = /^\\begin\{([^}]+)\}(.*)$/.exec(sig)
      if (!em) continue
      cmd.env = em[1]
      const args = toSnippet(em[2], 1)
      cmd.snippet = `\\\\begin{${escSnippet(em[1])}}${args.snippet}\n\t$0\n\\\\end{${escSnippet(em[1])}}`
    } else {
      cmd.snippet = toSnippet(sig).snippet
    }
    pkg.commands.push(cmd)
  }
  return pkg
}
