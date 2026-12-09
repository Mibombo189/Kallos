// The completion registry in the editor: named things by kind and usage patterns,
// merged from three sources that are read the same way for every package:
//
//  1. the installed package sources (main/srcindex.ts, via srcCompletion.ts);
//  2. the completion files (.cwl) of the loaded packages: name lists such as "red#B",
//     definers such as "\definecolor{name%specialDef}...#s#%color", statement
//     commands whose signature ends in ";";
//  3. the project: its declarations (\definecolor{myred}), node names and usage.
//
// The contexts at the end (statements, parentheses, punctuation-led options) are
// syntax shapes, not package rules: what they offer comes from the registry.

import { emptyUsage, kindsFor, kindTier, mergeUsage, normKind, scanUsage, unifyDeclarers, type Usage } from '@shared/latexScan'
import type { SrcKey } from '@shared/types'
import type { CwlCommand, CwlKey, CwlPackage } from './cwl'
import { indexVersion, merged } from './projectIndex'
import { srcChildren, srcIndex, toCwlKey } from './srcCompletion'
import { isEscaped } from './text'

// ------------------------------------------------------------------ completion-file facts

interface CwlFacts {
  /** Lists by kind ("color" -> [red, green, ...]). */
  specials: Map<string, string[]>
  /** Commands whose first argument declares a name: "\\definecolor" -> "color", "\\newtcolorbox" -> "environment". */
  definers: Map<string, string>
  /** Commands that start statements ending in ";" (\draw ... ;). */
  statements: Set<string>
  usage: Usage
}

let cwl: CwlFacts = { specials: new Map(), definers: new Map(), statements: new Set(), usage: emptyUsage() }
let cacheKey = ''
let kindCache = new Map<string, string[]>()

/** Called when the set of loaded completion files changes. */
export function setCwlFacts(pkgs: CwlPackage[], commands: CwlCommand[], optsOf: Record<string, string[]>): void {
  const specials = new Map<string, string[]>()
  const definers = new Map<string, string>()
  const statements = new Set<string>()
  const corpus: string[] = []
  for (const p of pkgs) {
    for (const [k, names] of Object.entries(p.specials)) specials.set(k, [...(specials.get(k) ?? []), ...names])
    for (const s of p.optSpecials) if ((optsOf[p.name] ?? []).includes(s.opt)) specials.set(s.kind, [...(specials.get(s.kind) ?? []), s.name])
    for (const b of p.keyvals) corpus.push('[' + b.keys.map((k) => k.name).join(',') + ']')
  }
  for (const c of commands) {
    corpus.push(c.signature)
    if (/;\s*$/.test(c.signature)) statements.add(c.name)
    const first = c.args[0]
    if (first === undefined) continue
    const special = /(?:^|#)s#%(\w+)/.exec(c.cls)?.[1]
    if (special && /%specialDef/.test(first)) definers.set(c.name, normKind(special))
    else if (/%envname|^envname$/.test(first) || (/N/.test(c.cls) && /env/i.test(first))) definers.set(c.name, 'environment')
  }
  cwl = { specials, definers, statements, usage: scanUsage(corpus.join('\n')) }
  cacheKey = ''
}

// ------------------------------------------------------------------ names by kind

function project(): { names: Map<string, string[]>; usage: Usage; envs: string[] } {
  const f = merged()
  const names = new Map<string, string[]>()
  const add = (k: string, n: string): void => {
    const arr = names.get(k) ?? []
    if (!arr.includes(n)) arr.push(n)
    names.set(k, arr)
  }
  const kindOf = unifyDeclarers(f.decls.map((d) => d[0]))
  for (const [d, n] of f.decls) {
    const k = cwl.definers.get('\\' + d) ?? kindOf.get(d)
    if (k) add(k, n)
  }
  for (const [c, n] of f.calls) {
    const k = cwl.definers.get('\\' + c)
    if (k) add(k, n)
  }
  return { names, usage: f.usage, envs: names.get('environment') ?? [] }
}

let projMemo: { key: string; p: ReturnType<typeof project> } | null = null
function proj(): ReturnType<typeof project> {
  const key = `${indexVersion()}|${cwl.definers.size}|${cwl.specials.size}`
  if (projMemo?.key !== key) projMemo = { key, p: project() }
  return projMemo.p
}

/** All kinds with their names: completion-file lists first, then the project, then the sources. */
export function allKinds(): Map<string, string[]> {
  const src = srcIndex()
  const key = `${indexVersion()}|${src?.files ?? 0}|${Object.keys(src?.names ?? {}).length}|${cwl.specials.size}|${cwl.definers.size}`
  if (key === cacheKey) return kindCache
  const out = new Map<string, string[]>()
  const add = (k: string, ns: string[]): void => {
    out.set(k, [...new Set([...(out.get(k) ?? []), ...ns])])
  }
  for (const [k, ns] of cwl.specials) add(k, ns)
  for (const [k, ns] of proj().names) add(k, ns)
  for (const [k, ns] of Object.entries(src?.names ?? {})) add(k, ns)
  kindCache = out
  cacheKey = key
  return out
}

/** Names of the kinds a key or argument name stands for ("fill color" -> colours, "mark" -> plot marks). */
export function namesOf(word: string): string[] {
  const kinds = allKinds()
  return [...new Set(kindsFor(word, kinds.keys()).flatMap((k) => kinds.get(k) ?? []))]
}

export function namesOfKinds(ks: string[]): string[] {
  const kinds = allKinds()
  return [...new Set(ks.flatMap((k) => kinds.get(k) ?? []))]
}

/** Values for a key: its name names a kind, else the words of its placeholder ("%<end arrow spec%>" -> arrows). */
export function valuesForKey(keyName: string, key: CwlKey | null): string[] {
  const out = new Set<string>()
  const add = (ns: string[]): void => ns.forEach((n) => out.add(n))
  if (key?.special) add(namesOf(key.special))
  add(namesOf(keyName))
  if (!out.size && key?.placeholder) {
    const kinds = allKinds()
    for (const w of key.placeholder.split(/[^A-Za-z]+/).filter((x) => x.length >= 4)) {
      add([...kinds.keys()].filter((k) => kindTier(w, k) === 2 && (k === normKind(w) || k.endsWith(normKind(w)))).flatMap((k) => kinds.get(k) ?? []))
    }
  }
  return [...out]
}

/** Environments the project declares through definers (\newenvironment, \newtcolorbox, \newtheorem, ...). */
export function projectEnvs(): string[] {
  return proj().envs
}

function usage(): Usage {
  const u = emptyUsage()
  mergeUsage(u, srcIndex()?.usage ?? emptyUsage())
  mergeUsage(u, cwl.usage)
  mergeUsage(u, proj().usage, 3)
  return u
}

/** Kinds whose names follow a learned pattern, e.g. the kind of most names in "(x.part)". */
function dominant(counts: Record<string, number>, min = 3): string[] {
  const kinds = allKinds()
  const score = new Map<string, number>()
  const of = new Map<string, string>()
  for (const [k, ns] of kinds) for (const n of ns) if (!of.has(n)) of.set(n, k)
  for (const [n, c] of Object.entries(counts)) {
    const k = of.get(n)
    if (k) score.set(k, (score.get(k) ?? 0) + c)
  }
  const best = [...score].sort((a, b) => b[1] - a[1])[0]
  if (!best || best[1] < min) return []
  // The winning kind and its variants (pgfarrow and arrow).
  return kindsFor(best[0], kinds.keys()).concat(best[0]).filter((k, i, a) => a.indexOf(k) === i)
}

/** Names written after punctuation in options ("-{Stealth}", "->"): learned from usage. */
export function punctNames(): string[] {
  // Bare "<" and ">" are shorthands in every such option ("->"): they say nothing about the kind.
  return namesOfKinds(dominant(Object.fromEntries(Object.entries(usage().punct).filter(([n]) => /[A-Za-z]/.test(n)))))
}

/** Names written after a dot in parentheses ("(a.north)"): learned from usage. */
export function dotNames(): string[] {
  const parts: Record<string, number> = {}
  for (const [k, n] of Object.entries(usage().dots)) parts[k.split('\u0000')[1]] = (parts[k.split('\u0000')[1]] ?? 0) + n
  return namesOfKinds(dominant(parts))
}

/** Things named in parentheses: project node names, names used before ".part" in the sources, and "<name><suffix>:" forms (axis cs:). */
export function parenItems(): { label: string; insert: string; kind: 'node' | 'system' }[] {
  const u = usage()
  const dotSet = new Set(dotNames())
  const out: { label: string; insert: string; kind: 'node' | 'system' }[] = []
  const seen = new Set<string>()
  const push = (label: string, insert: string, kind: 'node' | 'system'): void => {
    if (seen.has(label)) return
    seen.add(label)
    out.push({ label, insert, kind })
  }
  for (const n of [...merged().nodes, ...Object.keys(proj().usage.ids)]) push(n, n, 'node')
  // Learned suffixes: "axis cs" is the coordinatesystem "axis" plus " cs".
  const kinds = allKinds()
  const suffix = new Map<string, Map<string, number>>()
  for (const [phrase, c] of Object.entries(u.colons)) {
    for (const [k, ns] of kinds) {
      for (const n of ns) {
        if (phrase !== n && !phrase.startsWith(n + ' ')) continue
        const sfx = phrase.slice(n.length)
        const m = suffix.get(k) ?? new Map<string, number>()
        m.set(sfx, (m.get(sfx) ?? 0) + c)
        suffix.set(k, m)
      }
    }
  }
  for (const [k, m] of [...suffix].sort((a, b) => sum(b[1]) - sum(a[1]))) {
    if (sum(m) < 2) continue
    const sfx = [...m].sort((a, b) => b[1] - a[1])[0][0]
    for (const n of kinds.get(k) ?? []) push(n + sfx, n + sfx + ':', 'system')
  }
  const named = new Map<string, number>()
  for (const [k, c] of Object.entries(u.dots)) {
    const [name, part] = k.split('\u0000')
    if (dotSet.has(part) && name.length > 1) named.set(name, (named.get(name) ?? 0) + c)
  }
  for (const [n] of [...named].sort((a, b) => b[1] - a[1])) push(n, n, 'node')
  return out
}

const sum = (m: Map<string, number>): number => [...m.values()].reduce((a, b) => a + b, 0)

// ------------------------------------------------------------------ statements

/** Statement commands: completion-file signatures ending in ";" and commands the project uses that way. */
export function isStatementCommand(cmd: string): boolean {
  return cwl.statements.has(cmd) || (proj().usage.stmts[cmd.slice(1)] ?? 0) >= 2
}

/** Words of a statement command's grammar: used ones first (with what follows them), then the parser's keywords. */
export function statementWords(cmd: string): { word: string; snippet: string; used: number }[] {
  const u = usage()
  const per = new Map<string, Map<string, number>>()
  const c0 = cmd.slice(1)
  for (const [k, n] of Object.entries(u.words)) {
    const [c, w, seq] = k.split('\u0000')
    if (c !== c0 && !isStatementCommand('\\' + c)) continue
    const m = per.get(w) ?? new Map<string, number>()
    m.set(seq, (m.get(seq) ?? 0) + n)
    per.set(w, m)
  }
  const src = srcIndex()
  const stem = src?.defs[cmd]
  for (const w of (stem && src?.keywords[stem]) || []) if (!per.has(w)) per.set(w, new Map([['', 0]]))
  const out: { word: string; snippet: string; used: number }[] = []
  for (const [w, m] of per) {
    const [seq] = [...m].sort((a, b) => b[1] - a[1])[0]
    let n = 1
    const snippet = w + [...seq].map((o) => (o === '(' ? ` (\${${n++}})` : o === '[' ? `[\${${n++}}]` : ` {\${${n++}}}`)).join('')
    out.push({ word: w, snippet, used: sum(m) })
  }
  return out.sort((a, b) => b.used - a.used || a.word.localeCompare(b.word))
}

/** The statement command whose statement the cursor is in (after it, before its ";"). */
export function statementAt(t: string): { cmd: string; start: number } | null {
  const semi = t.lastIndexOf(';')
  const tail = t.slice(semi + 1)
  let found: { cmd: string; start: number } | null = null
  for (const m of tail.matchAll(/\\([A-Za-z]+)(?![A-Za-z@])/g)) if (isStatementCommand('\\' + m[1])) found = { cmd: '\\' + m[1], start: semi + 1 + m.index! }
  return found
}

/** Depth of unclosed (, [ and { between `from` and the end of `t`. */
function depthFrom(t: string, from: number): number {
  let d = 0
  for (let i = from; i < t.length; i++) {
    const c = t[i]
    if (isEscaped(t, i)) continue
    if (c === '[' || c === '{' || c === '(') d++
    else if (c === ']' || c === '}' || c === ')') d--
  }
  return d
}

/** Typing a word inside a statement, outside brackets: "\draw (0,0) ci|". */
export function statementWordContext(t: string): { cmd: string; start: number } | null {
  const st = statementAt(t)
  if (!st) return null
  const after = t.slice(st.start + st.cmd.length)
  if (!after.length || depthFrom(t, st.start) !== 0) return null
  const w = /(?:^|[\s)\]}])([a-z]+)$/.exec(after)
  if (!w || !w[1]) return null
  return { cmd: st.cmd, start: t.length - w[1].length }
}

/** Inside "(" in a statement or a key value: "(a.no|", "(ax|". */
export function parenContext(t: string): { start: number; afterDot: string | null } | null {
  const m = /\(([^()[\]{};]*)$/.exec(t)
  if (!m) return null
  const before = t.slice(0, m.index)
  if (!statementAt(before) && !/=\s*\{?\s*$/.test(before)) return null
  const inner = m[1]
  const dot = /^([A-Za-z][\w -]*)\.([\w ]*)$/.exec(inner)
  if (dot) return { start: t.length - dot[2].length, afterDot: dot[1] }
  if (!/^[\w .*-]*$/.test(inner)) return null // typing coordinates, "axis cs:1,2" ...
  return { start: t.length - inner.length, afterDot: null }
}

// ------------------------------------------------------------------ punctuation-led options

/**
 * Inside an option written with punctuation ("-{Ste|", "<-{Latex[le|"): either the
 * name after the punctuation or, inside "Name[...]", the keys of things of that kind.
 */
export function punctContext(t: string): { kind: 'name'; start: number } | { kind: 'keys'; name: string; start: number } | null {
  let depth = 0
  for (let i = t.length - 1; i >= 0 && i > t.length - 400; i--) {
    const c = t[i]
    if ((c === '}' || c === ']') && !isEscaped(t, i)) depth++
    else if ((c === '{' || c === '[') && !isEscaped(t, i)) {
      if (depth) {
        depth--
        continue
      }
      const typed = t.slice(i + 1)
      if (c === '{') {
        const pre = t.slice(Math.max(0, i - 12), i)
        if (!/(^|[\s,[{=])[<>|-]*$/.test(pre) || !/[-<>|]$/.test(pre)) return null
        const w = /[A-Za-z ]*$/.exec(typed)!
        if (/[^\w\s]/.test(typed.slice(0, typed.length - w[0].length).replace(/[\s{}]/g, ''))) return null
        return { kind: 'name', start: t.length - w[0].trimStart().length }
      }
      const name = /([A-Za-z][A-Za-z ]*)\s*$/.exec(t.slice(0, i))
      if (!name) return null
      const beforeName = t.slice(Math.max(0, i - name[0].length - 14), i - name[0].length)
      if (!/[-<>|{]\s*$/.test(beforeName)) return null
      const item = typed.slice(typed.lastIndexOf(',') + 1)
      if (item.includes('=')) return null
      return { kind: 'keys', name: name[1].trim(), start: t.length - item.trimStart().length }
    }
  }
  return null
}

/** Keys for things of the kind `name` belongs to: the key directory named after the kind ("/pgf/arrow keys"). */
export function keysForNamed(name: string): CwlKey[] {
  const kinds = allKinds()
  const ks = [...kinds].filter(([, ns]) => ns.includes(name)).map(([k]) => k)
  if (!ks.length) return []
  const out: CwlKey[] = []
  for (const [dir, kids] of srcChildren()) {
    const leaf = dir.slice(dir.lastIndexOf('/') + 1)
    const w = leaf.replace(/\s+(keys|options)$/, '')
    if (w === leaf || !ks.some((k) => kindTier(w, k) === 2)) continue
    for (const k of kids as SrcKey[]) if (!k.h && !out.some((o) => o.name === k.p.slice(dir.length + 1))) out.push(toCwlKey(k))
  }
  return out
}

/** Typing "-Ste" as a bare option item: the name part. */
export function punctItem(prefix: string): number | null {
  const m = /^[<>|]*-[-<>|]*([A-Za-z][A-Za-z ]*)?$/.exec(prefix)
  return m ? prefix.length - (m[1]?.length ?? 0) : null
}

