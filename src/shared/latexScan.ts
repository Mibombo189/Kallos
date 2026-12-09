// Generic scanning of LaTeX text for the completion registry. The same code reads
// installed package sources (main process) and the user's project (renderer).
//
// Nothing here knows a package. It reads conventions of TeX code itself:
//  - declaring commands: \<prefix>declare<kind>{name}, \new<kind>{name}, \<kind>let{name}
//    (\pgfdeclareshape{circle} declares a "shape", \definecolor{red} a "color");
//  - sub-declarations inside a declaration body (\anchor{north} in a shape);
//  - keyword parsers: TeX recognises words with delimited macros, so
//    \def\x@circle ircle{...} means the word "circle" is grammar;
//  - usage: statements ending in ";", option items led by punctuation (-{Name}),
//    "(name.part)" and "(phrase:" in parentheses;
//  - setters: commands whose definition hands their argument to a key framework
//    (\def\foo{\pgfqkeys{/foo}}, \keys_set:nn{foo}{#1}, \setkeys{foo}{#1});
//  - library loaders: \use<x>library{name} and the file-name templates the
//    loading code uses (\input{<x>library\name.code.tex}).

export const BAD = /[\\#{}$&^~%]/

export function stripComments(t: string): string {
  return t.replace(/(^|[^\\])%.*$/gm, '$1')
}

/** Balanced {...} group starting at t[i] === '{'; returns [content, endIndex]. */
export function group(t: string, i: number): [string, number] | null {
  if (t[i] !== '{') return null
  let depth = 0
  for (let j = i; j < t.length && j < i + 400_000; j++) {
    const c = t[j]
    if (c === '\\') {
      j++
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return [t.slice(i + 1, j), j]
    }
  }
  return null
}

// ------------------------------------------------------------------ kinds

/** "Coordinate Systems" -> "coordinatesystem", "pgfarrows" -> "pgfarrow". */
export function normKind(w: string): string {
  let k = w.toLowerCase().replace(/[^a-z]/g, '')
  if (k.endsWith('ies') && k.length > 5) k = k.slice(0, -3) + 'y'
  else if (k.endsWith('s') && !k.endsWith('ss') && k.length > 4) k = k.slice(0, -1)
  return k
}

/**
 * Kind of thing a declaring command names: \pgfdeclareshape -> "shape",
 * \definecolor -> "color", \newtcolorbox -> "tcolorbox", \colorlet -> "color",
 * \pgfarrowsdeclare -> "pgfarrow". Null for other commands.
 */
export function declKind(cmd: string): string | null {
  const c = cmd.replace(/^\\/, '')
  if (!/^[A-Za-z]+$/.test(c)) return null
  const m = /^[A-Za-z]*?(?:declare|define|create|provide|new)([A-Za-z]{3,})$/i.exec(c) ?? /^([a-z]{3,})(?:declare|define)$/.exec(c) ?? /^([a-z]{3,})let$/.exec(c)
  return m ? normKind(m[1]) : null
}

/**
 * How well a key or argument name ("mark", "cycle list name", "baseColor", "arrows")
 * names a kind ("plotmark", "plotcyclelist", "color", "pgfarrow"):
 * 2 = same word or one ends with the other, 1 = the kind starts with it, 0 = no.
 */
export function kindTier(word: string, kind: string): 0 | 1 | 2 {
  const w = normKind(word.replace(/\s+names?$/i, ''))
  if (w.length < 3 || !kind) return 0
  if (kind === w || kind.endsWith(w) || (kind.length >= 4 && w.endsWith(kind))) return 2
  if (kind.startsWith(w)) return 1
  return 0
}

/** The kinds a word names: the best tier only (so "color" does not pull in "colormap"). */
export function kindsFor(word: string, kinds: Iterable<string>): string[] {
  const tiers: string[][] = [[], [], []]
  for (const k of kinds) tiers[kindTier(word, k)].push(k)
  return tiers[2].length ? tiers[2] : tiers[1]
}

const okName = (n: string): boolean => !!n && n.length <= 50 && !/[\\{}#%@$]|^\/|\/\./.test(n)

/**
 * Declarations in a text as [declarer, name] pairs. The declarer is a command name
 * ("pgfdeclareshape"; its kind is worked out later, see unifyDeclarers), "=key"
 * for values written key={name}{spec}, or "^word" for a sub-declaration
 * (\anchor{north} inside \pgfdeclareshape{circle}{...}).
 */
export function scanDecls(t: string): [string, string][] {
  const out: [string, string][] = []
  // Sub-declarations count only for commands used in several declaration bodies
  // (\anchor in every shape), not for one-off calls.
  const subs: [string, string][] = []
  const bodiesWith = new Map<string, number>()
  for (const m of t.matchAll(/\\([A-Za-z]+)\*?\s*(?:\[[^\]]*\]\s*)?\{\s*(?:name\s*=\s*)?([^{}\\#%,]*?)\s*([,}])/g)) {
    if (!declKind(m[1]) || !okName(m[2])) continue
    out.push([m[1], m[2]])
    if (m[3] !== '}') continue
    // Body groups right after the name: sub-declarations such as \anchor{north}.
    let i = m.index! + m[0].length
    for (let g = 0; g < 3; g++) {
      while (/\s/.test(t[i] ?? '')) i++
      if (t[i] === '[') {
        const e = t.indexOf(']', i)
        if (e < 0) break
        i = e + 1
        continue
      }
      const grp = group(t, i)
      if (!grp) break
      if (grp[0].includes('\\')) {
        const seen = new Set<string>()
        for (const s of grp[0].matchAll(/\\(?:inherit)?([a-z]{3,})\s*(?:\[[^\]]*\]\s*)?\{\s*([A-Za-z][\w ]*?)\s*\}/g)) {
          subs.push([s[1], s[2]])
          seen.add(s[1])
        }
        for (const w of seen) bodiesWith.set(w, (bodiesWith.get(w) ?? 0) + 1)
      }
      i = grp[1] + 1
    }
  }
  for (const [w, n] of subs) if ((bodiesWith.get(w) ?? 0) >= 3) out.push(['^' + w, n])
  for (const m of t.matchAll(/(?:^|[,{\s])(\/?[A-Za-z][\w /]*?)\s*=\s*\{\s*([A-Za-z][\w .-]*?)\s*\}\s*\{/g)) {
    const key = m[1].trim().split('/').pop()!.trim()
    if (key && okName(m[2])) out.push(['=' + key, m[2]])
  }
  return out
}

/**
 * Kind of each declarer. A declarer that extends another one's name is a variant of
 * it: \pgfdeclarepatternformonly declares patterns, \pgfarrowsdeclarealias arrows.
 */
export function unifyDeclarers(declarers: Iterable<string>): Map<string, string> {
  const all = [...new Set(declarers)].sort((a, b) => a.length - b.length)
  const out = new Map<string, string>()
  for (const d of all) {
    if (d.startsWith('=') || d.startsWith('^')) {
      out.set(d, normKind(d.slice(1)))
      continue
    }
    const base = all.find((b) => b !== d && !/^[=^]/.test(b) && d.startsWith(b) && declKind(b))
    const k = declKind(base ?? d)
    if (k) out.set(d, k)
  }
  return out
}

// ------------------------------------------------------------------ keyword grammar

/**
 * Words a package's parser recognises, from delimited macros:
 * \def\tikz@circle ircle{...} -> "circle" (the first letter was read before),
 * \def\tikz@fig ode{...} dispatched from {n}{...\tikz@fig} -> "node".
 * A word is kept only if it also stands alone somewhere in the file (comments
 * included), which drops fragments such as "ntrols".
 */
export function delimiterKeywords(stripped: string, raw: string): string[] {
  const dispatch = new Map<string, string>()
  for (const m of stripped.matchAll(/\{([a-z])\}\s*\{[^{}]*?\\([A-Za-z@]+)\s*\}/g)) dispatch.set(m[2], m[1])
  const out = new Set<string>()
  for (const m of stripped.matchAll(/\\(?:[gex]?def)\\([A-Za-z@]+) ([a-z]+)\s*[{#(]/g)) {
    const mac = m[1]
    const d = m[2]
    const cands: string[] = []
    const c = dispatch.get(mac)
    if (c) cands.push(c + d)
    for (const raw0 of mac.split('@')) {
      const seg = raw0.replace(/[A-Z0-9]+$/, '').toLowerCase()
      if (!seg) continue
      if (seg.length === 1) cands.push(seg + d)
      for (let k = 0; k < seg.length; k++) {
        const w = seg.slice(0, k) + d
        if (w === seg || (w.length >= 2 && (seg.startsWith(w) || w.startsWith(seg)))) {
          cands.push(w)
          break
        }
      }
    }
    if (d.length >= 4) cands.push(d)
    for (const w of cands) {
      if (w.length < 2 || w.length > 12 || out.has(w)) continue
      const hits = raw.match(new RegExp(`(?<![\\\\@A-Za-z])${w}(?![A-Za-z@])`, 'g'))?.length ?? 0
      if (hits >= 2) out.add(w)
    }
  }
  return [...out]
}

// ------------------------------------------------------------------ usage

export interface Usage {
  /** Statements ("\cmd ... ;") per command. */
  stmts: Record<string, number>
  /** Words at the top level of statements, by statement command, with the groups that follow: "draw\u0000node\u0000[{" -> 3. */
  words: Record<string, number>
  /** Names in option items led by punctuation: "-{Stealth}", "->", "<-latex". */
  punct: Record<string, number>
  /** "(name.part)" pairs: "current axis\u0000north" -> 2. */
  dots: Record<string, number>
  /** "(phrase:": "axis cs" -> 2. */
  colons: Record<string, number>
  /** Plain identifiers in parentheses inside statements: "(a)". */
  ids: Record<string, number>
}

export function emptyUsage(): Usage {
  return { stmts: {}, words: {}, punct: {}, dots: {}, colons: {}, ids: {} }
}

const inc = (r: Record<string, number>, k: string, n = 1): void => {
  r[k] = (r[k] ?? 0) + n
}

export function mergeUsage(into: Usage, u: Usage, weight = 1): Usage {
  for (const f of Object.keys(into) as (keyof Usage)[]) for (const [k, v] of Object.entries(u[f])) inc(into[f], k, v * weight)
  return into
}

/** Usage facts of a (comment-free) text. */
export function scanUsage(t: string): Usage {
  const u = emptyUsage()
  for (const m of t.matchAll(/\\([A-Za-z]+)(?![A-Za-z@])/g)) {
    const s0 = m.index! + m[0].length
    const semi = t.indexOf(';', s0)
    if (semi < 0 || semi - s0 > 400) continue
    let d = 0
    let end = -1
    for (let i = s0; i <= semi; i++) {
      const c = t[i]
      if (c === '\\') {
        if (/^\\(par|def|edef|gdef|let|begin|end|fi|else)(?![A-Za-z])/.test(t.slice(i, i + 7))) break
        i++
        continue
      }
      if (c === '{' || c === '[' || c === '(') d++
      else if (c === '}' || c === ']' || c === ')') {
        if (--d < 0) break
      } else if (c === '\n' && /^\n[ \t]*\n/.test(t.slice(i, i + 8))) break
      else if (c === ';' && d === 0) end = i
    }
    if (end < 0) continue
    const body = t.slice(s0, end)
    if (!body.includes('(')) continue
    inc(u.stmts, m[1])
    statementWords(m[1], body, u)
  }
  for (const m of t.matchAll(/\(\s*([A-Za-z][\w ]*?)\s*\.\s*([A-Za-z][\w ]*?)\s*\)/g)) inc(u.dots, `${m[1]}\u0000${m[2]}`)
  for (const m of t.matchAll(/\(\s*([A-Za-z][A-Za-z *]*?)\s*:/g)) inc(u.colons, m[1])
  for (const m of t.matchAll(/(?:^|[[,{])\s*([<>|]*-[-<>|]*\{?[^,\]=]{0,40}?)\s*(?=[\],])/g)) {
    for (const side of m[1].split('-')) {
      const n = side.replace(/\[[^\]]*\]?|[{}|]/g, '').trim()
      if (/^[<>]+$/.test(n) || /^[A-Za-z][\w ]{2,25}$/.test(n)) inc(u.punct, n)
    }
  }
  return u
}

/** Top-level words of a statement body and the kinds of groups that follow them. */
function statementWords(cmd: string, body: string, u: Usage): void {
  let d = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\') {
      i++
      while (/[A-Za-z@]/.test(body[i + 1] ?? '')) i++
      continue
    }
    if (c === '{' || c === '[' || c === '(') {
      if (d === 0 && c === '(') {
        const close = body.indexOf(')', i)
        const inner = close > 0 ? body.slice(i + 1, close).trim() : ''
        if (/^[A-Za-z][\w -]{0,30}$/.test(inner) && !/\s(cs|and)\b/.test(inner)) inc(u.ids, inner)
      }
      d++
      continue
    }
    if (c === '}' || c === ']' || c === ')') {
      d--
      continue
    }
    if (d !== 0 || !/[a-z]/.test(c) || /[A-Za-z@\d]/.test(body[i - 1] ?? '')) continue
    let j = i
    while (/[a-z]/.test(body[j] ?? '')) j++
    const word = body.slice(i, j)
    i = j - 1
    if (word.length < 2 || word.length > 12 || /[A-Za-z]/.test(body[j] ?? '')) continue
    // Which groups follow: "node[..] {..}" -> "[{"
    let seq = ''
    let k = j
    while (seq.length < 2) {
      while (/\s/.test(body[k] ?? '')) k++
      const o = body[k]
      if (o !== '(' && o !== '[' && o !== '{') break
      seq += o
      const close = o === '(' ? ')' : o === '[' ? ']' : '}'
      let dd = 0
      for (; k < body.length; k++) {
        if (body[k] === o) dd++
        else if (body[k] === close && --dd === 0) break
      }
      k++
    }
    inc(u.words, `${cmd}\u0000${word}\u0000${seq}`)
  }
}

// ------------------------------------------------------------------ command signatures

/**
 * Argument signature of a definition starting right after the command name at t[i]:
 * \newcommand\x[2][d] -> "[opt]{arg2}", \NewDocumentCommand\x{s o m} -> "*[opt]{arg1}",
 * \def\x(#1,#2) -> "(arg1,arg2)", \def\x#1#2 -> "{arg1}{arg2}".
 */
export function signatureAt(t: string, i: number, definer: string): string {
  const rest = t.slice(i, i + 200).replace(/^\s*\}?\s*/, '')
  if (/Document|Expandable/.test(definer)) {
    const g = group(rest, 0)
    if (!g) return ''
    let out = ''
    let n = 0
    const spec = g[0].replace(/\{[^{}]*\}/g, '')
    for (let k = 0; k < spec.length; k++) {
      const c = spec[k]
      if (c === 'm' || c === 'g' || c === 'G' || c === 'v') out += `{arg${++n}}`
      else if (c === 'o' || c === 'O') out += '[opt]'
      else if (c === 's') out += '*'
      else if ((c === 'd' || c === 'D' || c === 'r' || c === 'R') && spec[k + 2]) {
        out += `${spec[k + 1]}arg${++n}${spec[k + 2]}`
        k += 2
      } else if (c === 't' && spec[k + 1]) out += spec[++k]
    }
    return out
  }
  if (/def$/.test(definer)) {
    const p = /^([^{]*)\{/.exec(rest)?.[1] ?? ''
    if (!/#\d/.test(p)) return ''
    return /^(\s*#\d)+\s*$/.test(p) ? p.replace(/\s*#(\d)/g, '{arg$1}') : p.replace(/#(\d)/g, 'arg$1').trim()
  }
  const m = /^\[(\d)\]\s*(\[[^\]]*\])?/.exec(rest)
  if (!m) return ''
  const n = Number(m[1])
  let out = m[2] ? '[opt]' : ''
  for (let k = m[2] ? 2 : 1; k <= n; k++) out += `{arg${k}}`
  return out
}

// ------------------------------------------------------------------ setters and libraries

/** Body of the definition that starts right after a command name at t[i] (skips the parameter text or an xparse spec). */
export function defBody(t: string, i: number, xparse: boolean): string | null {
  while (/[\s}]/.test(t[i] ?? '')) i++
  if (xparse) {
    const spec = group(t, i)
    if (!spec) return null
    i = spec[1] + 1
    while (/\s/.test(t[i] ?? '')) i++
  }
  let n = 0
  while (i < t.length && t[i] !== '{' && n++ < 80) i++
  return group(t, i)?.[0] ?? null
}

const DEFINER = /\\(def|gdef|edef|xdef|newcommand|renewcommand|providecommand|DeclareRobustCommand|NewDocumentCommand|DeclareDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand)\*?\s*\{?\s*\\([A-Za-z]+)(?![A-Za-z@])/g

/**
 * Commands that set keys: [command, base path]. A base path starting with "\u0001"
 * names another setter ("\u0001tcbset/library" for \def\tcbuselibrary#1{\tcbset{library/.cd,#1}})
 * and is resolved once every file is read.
 */
export function scanSetters(t: string): [string, string][] {
  const out: [string, string][] = []
  for (const m of t.matchAll(DEFINER)) {
    const body = defBody(t, m.index! + m[0].length, /Document/.test(m[1]))
    if (body === null || body.length > 300) continue
    const b = body.trim()
    let base: string | null = null
    let r: RegExpExecArray | null
    if ((r = /\\pgfqkeys\s*\{([^{}#]*)\}\s*(\{\s*#1\s*\})?$/.exec(b))) base = r[1].trim()
    else if ((r = /\\pgfkeys\s*\{\s*(\/[^,{}#]*?)\/\.cd\s*,\s*#1\s*\}$/.exec(b))) base = r[1].trim()
    else if ((r = /\\keys_set:n[nVvox]?\s*\{\s*([^{}#]+?)\s*\}\s*\{\s*#1\s*\}$/.exec(b))) base = '/' + r[1].trim()
    else if ((r = /\\(?:setkeys|kvsetkeys)\*?\+?\s*(?:\[[^\]]*\])?\s*\{\s*([^{}#]+?)\s*\}\s*\{\s*#1\s*\}$/.exec(b))) base = `/xkv/${r[1].trim()}`
    else if ((r = /^\\([A-Za-z]+)\s*\{\s*(?:([^{}#,=]*?)\/\.cd\s*,\s*)?#1\s*\}$/.exec(b))) base = `\u0001${r[1]}${r[2] ? '/' + r[2].trim() : ''}`
    if (base && !BAD.test(base.replace(/^\u0001/, ''))) out.push([m[2], base])
  }
  return out
}

/** Library references \use<x>library{a,b}, \<x>uselibrary{...}, \use<x>module{...}: [stem, name, loader command]. */
export function scanLibraryRefs(t: string): [string, string, string][] {
  const out: [string, string, string][] = []
  for (const m of t.matchAll(/\\(([A-Za-z]*?)[Uu]se([A-Za-z]*?)(?:[Ll]ibrary|[Mm]odule))\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/g)) {
    const stem = (m[2] + m[3]).toLowerCase()
    if (!stem) continue
    for (const n of m[4].split(',').map((s) => s.trim())) if (n && !BAD.test(n) && n.length < 60) out.push([stem, n, '\\' + m[1]])
  }
  return out
}

/**
 * Lower-case words a package builds file names from: "{beamertheme}" handed to a loader
 * macro, "tikzlibrary\pgf@temp", "pgfplotslibrary#1". A word a loader reads as itself
 * (\RequirePackage{color}) does not count. Confirms file families (editor/placeholders.ts).
 */
export function fileNameStems(source: string): Set<string> {
  const out = new Set<string>()
  const re = /(\\(?:usepackage|RequirePackage|input|include|LoadClass|InputIfFileExists|IfFileExists)\s*(?:\[[^\]]*\]\s*)?)?[{\s]([A-Za-z]{4,})(?=(\}|#\d|\\[A-Za-z@]))/g
  for (const m of source.matchAll(re)) if (m[3] !== '}' || !m[1]) out.add(m[2].toLowerCase())
  return out
}

/**
 * File-name templates the loading code uses, "tikzlibrary*.code.tex":
 * \input{tikzlibrary\pgf@temp.code.tex}, \input tcb#1.code.tex, or a list of
 * (name, file) pairs such as \add@library{skins}{tcbskins.code.tex}.
 */
export function scanTemplates(t: string): string[] {
  const out = new Set<string>()
  for (const m of t.matchAll(/([A-Za-z][\w.-]*?)(?:\\[A-Za-z@]+|#\d)\s*(\.(?:code\.tex|sty|tex|def))/g)) out.add(`${m[1]}*${m[2]}`)
  for (const m of t.matchAll(/\{([A-Za-z][\w.-]*)\}\s*\{([A-Za-z][\w.-]*\.(?:code\.tex|sty|tex|def))\}/g)) {
    const i = m[2].indexOf(m[1])
    if (i >= 0) out.add(m[2].slice(0, i) + '*' + m[2].slice(i + m[1].length))
  }
  return [...out]
}

/**
 * Files a library reference may load: templates whose fixed part mentions the stem, or
 * that the stem's own sources use (tikz.code.tex falls back to "pgflibrary*.code.tex").
 * `templates` maps each template to the stems of the files it was found in.
 */
export function libraryFiles(stem: string, name: string, templates: Map<string, Set<string>>): string[] {
  const out: string[] = []
  for (const [tp, from] of templates) {
    if (tp.slice(0, tp.indexOf('*')).toLowerCase().includes(stem) || [...from].some((f) => f.toLowerCase().includes(stem))) out.push(tp.replace('*', name))
  }
  return out
}
