// The package registry: what the installed sources of the packages a project uses
// define. Every package is read the same way (see shared/latexScan.ts for the
// conventions); nothing here names a package.
//
//  - option keys with full paths, from the three key frameworks (pgfkeys, l3keys,
//    xkeyval/kvoptions), wherever a key list is given to any command;
//  - setters: commands that hand their argument to a key framework (\tikzset -> /tikz);
//  - package options, public commands with argument signatures, @-macros;
//  - named things by kind (shapes, anchors, arrow tips, colours, plot marks, ...);
//  - grammar words of keyword parsers and usage patterns (statements, "(name.anchor)").
//
// Discovery: \usepackage / \documentclass / library loads in the project are the
// roots; \RequirePackage, \input and library loads inside the sources are followed.

import { app } from 'electron'
import { existsSync, mkdirSync, promises as fsp, readFileSync, statSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import type { SrcIndex, SrcIndexRequest, SrcKey, TexInfo } from '@shared/types'
import {
  BAD,
  delimiterKeywords,
  emptyUsage,
  group,
  libraryFiles,
  mergeUsage,
  scanDecls,
  scanLibraryRefs,
  scanSetters,
  scanTemplates,
  scanUsage,
  signatureAt,
  stripComments,
  unifyDeclarers,
  type Usage
} from '@shared/latexScan'
import { kpseArgs, run, texEnv } from './tex'

interface FileFacts {
  refs: string[]
  /** Library loads: [stem, name], e.g. ["tikz", "calc"] for \usetikzlibrary{calc}. */
  libs: [string, string, string][]
  /** File-name templates of library loaders, "tikzlibrary*.code.tex". */
  templates: string[]
  keys: SrcKey[]
  searchAlso: [string, string[]][]
  options: string[]
  /** Public commands with their argument signature. */
  commands: [string, string][]
  internals: string[]
  decls: [string, string][]
  setters: [string, string][]
  keywords: string[]
  usage: Usage
  vocab: [string, string[]][]
  /** xkeyval families declared with an explicit prefix: [prefix, family], e.g. ["psset", "pst-fractal"]. */
  xkvFams: [string, string][]
  /** Commands and environments ("\\begin{name}") defined in a file that also defines keys. */
  defs: string[]
}

const CACHE_VERSION = 9
const MAX_FILES = 600
const MAX_SIZE = 3_000_000

const fileCache = new Map<string, { mtime: number; facts: FileFacts }>()
let diskLoaded = false
let diskDirty = false
const cacheFile = (): string => join(app.getPath('userData'), 'srcindex-cache.json')

function loadDisk(): void {
  if (diskLoaded) return
  diskLoaded = true
  try {
    const j = JSON.parse(readFileSync(cacheFile(), 'utf8'))
    if (j.v !== CACHE_VERSION) return
    for (const [k, v] of Object.entries(j.files as Record<string, { mtime: number; facts: FileFacts }>)) fileCache.set(k, v)
  } catch {
    /* no cache yet */
  }
}

function saveDisk(): void {
  if (!diskDirty) return
  diskDirty = false
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    writeFileSync(cacheFile(), JSON.stringify({ v: CACHE_VERSION, files: Object.fromEntries(fileCache) }))
  } catch {
    /* best effort */
  }
}

// ------------------------------------------------------------ parsing helpers

/** Split a key list at top-level commas. */
function items(body: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === ',' && depth === 0) {
      out.push(body.slice(start, i))
      start = i + 1
    }
  }
  out.push(body.slice(start))
  return out.map((s) => s.trim()).filter(Boolean)
}

function topEq(item: string): number {
  let depth = 0
  for (let i = 0; i < item.length; i++) {
    const c = item[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '=' && depth === 0) return i
  }
  return -1
}

function joinPath(base: string, name: string): string {
  const p = name.startsWith('/') ? name : `${base.replace(/\/+$/, '')}/${name}`
  return p.replace(/\s*\/\s*/g, '/').replace(/\/+/g, '/').replace(/\s+/g, ' ').trim()
}

const HANDLER =
  /^(.*?)\/\.(code(?: \d+ args| n args| args)?|ecode|style(?: \d+ args| n args| args)?|estyle|append style|prefix style|append code|prefix code|initial|store in|estore in|is choice|is if|default|value required|value forbidden|search also|is family|forward to|get|link|add code|unknown|try|retry|lastretry|expand once|expand twice|expanded)$/
/** A handler inside a key list ("name/.style="), which is how key lists are recognised. */
const HANDLER_AT = /\/\.(?:code|ecode|style|estyle|append style|prefix style|append code|prefix code|initial|store in|estore in|is choice|is if|is family|cd|search also|default|value required|value forbidden|unknown|forward to|add code)\b/y

/**
 * Groups that hold key lists: the innermost group led by a command around a
 * handler. Returns [open index, base path]: "/" for \pgfkeys, the first argument
 * for \pgfqkeys, else "\u0001<command>" to be resolved with the setters later.
 */
function keyListGroups(t: string): [number, string][] {
  const stack: { open: number; base: string | null }[] = []
  const marked = new Map<number, string>()
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (c === '\\') {
      i++
      while (/[A-Za-z@]/.test(t[i + 1] ?? '') && /[A-Za-z@]/.test(t[i])) i++
      continue
    }
    if (c === '{') {
      const pre = t.slice(Math.max(0, i - 160), i)
      let base: string | null = null
      const q = /\\pgfqkeys\s*\{([^{}]*)\}\s*$/.exec(pre)
      if (q) base = q[1].trim()
      else {
        const m = /\\([A-Za-z]+)\s*$/.exec(pre)
        if (m) base = m[1] === 'pgfkeys' ? '/' : m[1] === 'pgfqkeys' ? null : '\u0001' + m[1]
      }
      stack.push({ open: i, base })
    } else if (c === '}') stack.pop()
    else if (c === '/' && t[i + 1] === '.') {
      HANDLER_AT.lastIndex = i
      if (!HANDLER_AT.test(t)) continue
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s].base === null) continue
        marked.set(stack[s].open, stack[s].base!)
        break
      }
    }
  }
  return [...marked]
}

/** Package name of a source file: "tikzlibrarycalc.code.tex" -> "tikzlibrarycalc", "pst-fractal.tex" -> "pst-fractal". */
const stemOf = (file: string): string => basename(file).replace(/\.(sty|cls|tex|code\.tex|def)$/i, '').replace(/\.code$/, '')

export function parseFile(text: string, file: string): FileFacts {
  const t = stripComments(text)
  const pkg = stemOf(file)
  const f: FileFacts = {
    refs: [],
    libs: scanLibraryRefs(t),
    templates: scanTemplates(t),
    keys: [],
    searchAlso: [],
    options: [],
    commands: [],
    internals: [],
    decls: scanDecls(t),
    setters: scanSetters(t),
    keywords: delimiterKeywords(t, text),
    usage: { ...scanUsage(t), ids: {} },
    vocab: [],
    xkvFams: [],
    defs: []
  }
  const refs = new Set<string>()
  const addRef = (n: string, ext = '.tex'): void => {
    n = n.trim()
    if (!n || BAD.test(n) || n.length > 80) return
    refs.add(/\.[a-z]{2,4}$/i.test(n) ? n : n + ext)
  }
  for (const m of t.matchAll(/\\(?:RequirePackage|usepackage|RequirePackageWithOptions)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) for (const n of m[1].split(',')) addRef(n, '.sty')
  for (const m of t.matchAll(/\\(?:[A-Za-z@]*[Ii]nput[A-Za-z@]*|IfFileExists|file_input:n)\s*\{?\s*([A-Za-z0-9_.\-/]+)/g)) addRef(m[1])
  f.refs = [...refs]

  // ---- pgfkeys key lists
  const keys = new Map<string, SrcKey>()
  const addKey = (path: string, kind: SrcKey['k']): void => {
    if (BAD.test(path) || path.length > 120 || /\/\./.test(path)) return
    const old = keys.get(path)
    if (!old || (old.k === 'flag' && kind !== 'flag') || kind === 'choice' || kind === 'style') keys.set(path, { p: path, k: old?.k === 'choice' ? 'choice' : kind, pkg })
  }
  // "/pgf/number format/.is family" makes the key "/pgf/number format" act like ".cd".
  const families = new Set<string>()
  const parseBody = (body: string, base: string): void => {
    let path = base
    for (const it of items(body)) {
      const eq = topEq(it)
      const name = (eq >= 0 ? it.slice(0, eq) : it).trim()
      const value = eq >= 0 ? it.slice(eq + 1).trim() : ''
      if (/\/\.cd$/.test(name)) {
        path = joinPath(path, name.slice(0, -4))
        continue
      }
      if (/\/\.is family$/.test(name)) {
        families.add(joinPath(path, name.slice(0, -'/.is family'.length)))
        continue
      }
      if (eq < 0 && !BAD.test(name) && families.has(joinPath(path, name))) {
        path = joinPath(path, name)
        continue
      }
      const h = HANDLER.exec(name)
      if (!h) continue
      const keyName = h[1].trim()
      if (!keyName || BAD.test(keyName)) continue
      const full = joinPath(path, keyName)
      const handler = h[2]
      if (handler === 'search also') {
        const targets = value.replace(/^\{|\}$/g, '').split(',').map((s) => s.trim()).filter((s) => s.startsWith('/'))
        if (targets.length) f.searchAlso.push([full, targets])
        continue
      }
      let kind: SrcKey['k'] = 'value'
      if (/style/.test(handler)) kind = 'style'
      else if (handler === 'is if') kind = 'bool'
      else if (handler === 'is choice') kind = 'choice'
      else if (handler === 'value forbidden') kind = 'flag'
      else if (/^(code|ecode|add code|append code|prefix code)/.test(handler)) kind = /#1/.test(value) ? 'value' : 'flag'
      else if (/^(is family|unknown|try|retry|lastretry|forward to|get|link|expand|default)/.test(handler)) {
        if (handler === 'default') {
          const k = keys.get(full)
          if (k) k.d = true
        }
        continue
      }
      addKey(full, kind)
    }
  }
  for (const [open, base] of keyListGroups(t)) {
    const g = group(t, open)
    if (g) parseBody(g[0], base)
  }
  for (const m of t.matchAll(/\\pgfkeys(?:def|edef|setvalue|let)\s*\{([^}]+)\}/g)) {
    const p = m[1].trim().replace(/\/\.@cmd$/, '')
    if (p.startsWith('/') && !/\/\./.test(p)) addKey(joinPath('/', p), 'value')
  }
  // ---- l3keys
  for (const m of t.matchAll(/\\keys_define:n[nexo]?\s*\{\s*([^{}]*?)\s*\}\s*\{/g)) {
    const g = group(t, m.index! + m[0].length - 1)
    if (!g) continue
    const module = m[1].replace(/\s+/g, ' ').trim()
    for (const it of items(g[0])) {
      const km = /^([^.=]+?)\s*\.([a-z_]+)(?::[nNVvexoTFpwc]*)?\s*(?:=\s*([\s\S]*))?$/.exec(it)
      if (!km) continue
      const name = km[1].replace(/\s*\/\s*/g, '/').trim()
      if (!name || BAD.test(name)) continue
      const prop = km[2]
      const full = joinPath('/' + module, name)
      let kind: SrcKey['k'] = 'value'
      if (/^bool_g?set(_inverse)?$/.test(prop)) kind = 'bool'
      else if (prop === 'choice' || prop === 'choices') kind = 'choice'
      else if (prop === 'value_forbidden') kind = 'flag'
      else if (/^(groups|default|initial|value_required|usage|undefine|inherit)$/.test(prop)) continue
      addKey(full, kind)
      if (prop === 'choices' && km[3]) {
        const cg = group(km[3].trim(), 0)
        if (cg) for (const c of cg[0].split(',').map((s) => s.trim()).filter((s) => s && !BAD.test(s))) addKey(`${full}/${c}`, 'flag')
      }
    }
  }
  // ---- xkeyval / kvoptions / LaTeX options
  // \define@key[prefix]{family}{key}[default]{code}; cmdkey/boolkey take a macro prefix
  // after the family; choicekey has an optional [bin] before its {alternatives}.
  // A prefix other than the default KV (e.g. PSTricks' "psset") marks families whose
  // keys are all set together by one command (\psset and every PSTricks object).
  const xkvFams = new Set<string>()
  const noteFam = (prefix: string | undefined, fam: string): void => {
    const p = (prefix ?? '').trim()
    if (p && p !== 'KV' && !BAD.test(p)) xkvFams.add(`${p}\u0000${fam}`)
  }
  for (const m of t.matchAll(/\\define@(key|cmdkey|boolkey|choicekey)\*?\+?\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}(?:\s*(?:\[[^\]]*\])?\s*\{([^}]*)\})?/g)) {
    const fam = m[3].trim()
    const name = m[4].trim()
    if (!fam || !name || BAD.test(name + fam)) continue
    noteFam(m[2], fam)
    const full = `/xkv/${fam}/${name}`
    addKey(full, m[1] === 'boolkey' ? 'bool' : m[1] === 'choicekey' ? 'choice' : 'value')
    if (m[1] === 'choicekey' && m[5]) for (const c of m[5].split(',').map((s) => s.trim()).filter((s) => s && !BAD.test(s))) addKey(`${full}/${c}`, 'flag')
  }
  // List forms: \define@cmdkeys[prefix]{family}[macro prefix]{key1,key2,...}[default]
  for (const m of t.matchAll(/\\define@(cmdkeys|boolkeys)\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
    const fam = m[3].trim()
    if (!fam || BAD.test(fam)) continue
    noteFam(m[2], fam)
    for (const name of m[4].split(',').map((s) => s.trim()).filter((s) => s && !BAD.test(s))) addKey(`/xkv/${fam}/${name}`, m[1] === 'boolkeys' ? 'bool' : 'value')
  }
  f.xkvFams = [...xkvFams].map((s) => s.split('\u0000') as [string, string])
  if (/\.(sty|cls)$/i.test(file)) {
    const opts = new Set<string>()
    for (const m of t.matchAll(/\\(?:DeclareOption|DeclareOptionX|DeclareStringOption|DeclareBoolOption|DeclareComplementaryOption|DeclareVoidOption|DeclareDefaultOption)\s*(?:\[[^\]]*\])?\s*\{([^}*]+)\}/g)) {
      const o = m[1].trim()
      if (o && !BAD.test(o)) opts.add(o)
    }
    for (const m of t.matchAll(/\\DeclareKeys\s*(?:\[[^\]]*\])?\s*\{/g)) {
      const g = group(t, m.index! + m[0].length - 1)
      if (g) for (const it of items(g[0])) {
        const k = /^([^.=]+?)\s*\./.exec(it)?.[1]?.trim()
        if (k && !BAD.test(k)) opts.add(k)
      }
    }
    f.options = [...opts]
  }
  // ---- macros: public commands (no @) with their signature, and @-macros
  const pub = new Map<string, string>()
  for (const m of t.matchAll(/\\(def|gdef|edef|xdef|newcommand|renewcommand|providecommand|DeclareRobustCommand|NewDocumentCommand|DeclareDocumentCommand|ProvideDocumentCommand|NewExpandableDocumentCommand|DeclareMathOperator|newrobustcmd|DeclareSIUnit|DeclareTextSymbol|DeclareMathSymbol)\*?\s*\{?\s*\\([A-Za-z]+)(?![A-Za-z@])/g)) {
    const name = '\\' + m[2]
    if (!pub.has(name) || !pub.get(name)) pub.set(name, signatureAt(t, m.index! + m[0].length, m[1]))
  }
  f.commands = [...pub].slice(0, 6000)
  const internal = new Set<string>()
  for (const m of t.matchAll(/\\(?:def|edef|gdef|xdef|let|newcommand|renewcommand|providecommand|newdimen|newcount|newskip|newmuskip|newtoks|newbox|newif|newlength|newcounter|chardef|mathchardef|countdef|dimendef|csdef|protected@edef|protected@xdef|DeclareRobustCommand)\*?\s*\{?\s*\\([A-Za-z@]*@[A-Za-z@]*)/g)) {
    if (m[1].length > 2 && m[1].length < 60) internal.add('\\' + m[1])
  }
  f.internals = [...internal]
  // Commands defined next to keys: a command whose completion file lists no keys
  // (\psfractal[...] in pst-fractal.cwl) gets the keys of the file that defines it.
  if (keys.size) {
    const defs = new Set<string>(pub.keys())
    for (const m of t.matchAll(/\\(?:newenvironment|renewenvironment|NewDocumentEnvironment|DeclareDocumentEnvironment)\*?\s*(?:\[[^\]]*\])?\s*\{([A-Za-z*]+)\}/g)) defs.add(`\\begin{${m[1]}}`)
    f.defs = [...defs].slice(0, 3000)
  }
  // Words used inside the extra groups of multi-group values, e.g. colormap={name}{rgb255=(...) color=(...)}.
  const vocab = new Map<string, Set<string>>()
  for (const m of t.matchAll(/([A-Za-z][A-Za-z ]*?)\s*=\s*\{[^{}]*\}\s*\{([^{}]*)\}/g)) {
    const k = m[1].trim().split(/\s*\/\s*/).pop()!.trim()
    if (!k || k.length > 30) continue
    const set = vocab.get(k) ?? new Set<string>()
    for (const w of m[2].matchAll(/(?:^|[\s;])([A-Za-z][A-Za-z0-9 ]*?)\s*(?:\([^)]*\))?\s*=/g)) if (w[1].length < 30) set.add(w[1].trim())
    if (set.size) vocab.set(k, set)
  }
  f.vocab = [...vocab].map(([k, s]) => [k, [...s]])
  f.keys = [...keys.values()]
  return f
}

// ------------------------------------------------------------ file resolution

async function locate(info: TexInfo, names: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!info.tools.kpsewhich || !names.length) return out
  for (let i = 0; i < names.length; i += 60) {
    const chunk = names.slice(i, i + 60)
    const r = await run(info.tools.kpsewhich, kpseArgs(info, chunk), { env: texEnv(info), timeoutMs: 30000 })
    for (const line of r.stdout.split(/\r?\n/)) {
      const p = line.trim()
      if (p && existsSync(p)) out.set(basename(p).toLowerCase(), p)
    }
  }
  return out
}

async function factsOf(path: string): Promise<FileFacts | null> {
  let st
  try {
    st = statSync(path)
  } catch {
    return null
  }
  if (st.size > MAX_SIZE) return null
  const hit = fileCache.get(path)
  if (hit && hit.mtime === st.mtimeMs) return hit.facts
  const text = await fsp.readFile(path, 'latin1')
  const facts = parseFile(text, path)
  fileCache.set(path, { mtime: st.mtimeMs, facts })
  diskDirty = true
  return facts
}

/** Resolve setter chains: \tcbuselibrary -> "\u0001tcbset/library" -> "/tcb/library". */
export function resolveSetters(defs: [string, string][]): Record<string, string> {
  const raw = new Map<string, string>()
  for (const [c, b] of defs) if (!raw.has(c)) raw.set(c, b)
  const memo = new Map<string, string | null>()
  const res = (c: string, depth = 0): string | null => {
    if (memo.has(c)) return memo.get(c)!
    const b = raw.get(c)
    let out: string | null = null
    if (b && !b.startsWith('\u0001')) out = b
    else if (b && depth < 6) {
      const [head, ...rest] = b.slice(1).split('/')
      const r = res(head, depth + 1)
      out = r === null ? null : rest.length ? joinPath(r, rest.join('/')) : r
    }
    memo.set(c, out)
    return out
  }
  const out: Record<string, string> = {}
  for (const c of raw.keys()) {
    const r = res(c)
    if (r) out['\\' + c] = r
  }
  return out
}

const resultCache = new Map<string, { at: number; index: SrcIndex }>()

export async function buildSrcIndex(info: TexInfo, req: SrcIndexRequest): Promise<SrcIndex> {
  loadDisk()
  const start: string[] = []
  for (const p of req.packages) start.push(`${p}.sty`)
  for (const c of req.classes) start.push(`${c}.cls`)
  const key = [...new Set(start)].sort().join('|') + '#' + req.libraries.map((l) => `${l.stem}:${l.name}`).sort().join('|')
  const cached = resultCache.get(key)
  if (cached && !req.force && Date.now() - cached.at < 10 * 60_000) return cached.index

  const seen = new Set<string>()
  const files: { path: string; facts: FileFacts }[] = []
  const libRefs = new Map<string, [string, string]>()
  for (const l of req.libraries) libRefs.set(`${l.stem}\u0000${l.name}`, [l.stem, l.name])
  const templates = new Map<string, Set<string>>()
  let frontier = [...new Set(start.map((s) => s.toLowerCase()))]
  for (let depth = 0; depth < 14 && frontier.length && files.length < MAX_FILES; depth++) {
    frontier = frontier.filter((n) => !seen.has(n))
    frontier.forEach((n) => seen.add(n))
    const found = await locate(info, frontier)
    const next: string[] = []
    for (const n of frontier) {
      const p = found.get(n)
      if (!p || files.length >= MAX_FILES) continue
      const facts = await factsOf(p)
      if (!facts) continue
      files.push({ path: p, facts })
      for (const r of facts.refs) next.push(r.toLowerCase())
      for (const x of facts.templates) templates.set(x, (templates.get(x) ?? new Set<string>()).add(stemOf(p)))
      for (const l of facts.libs) libRefs.set(`${l[0]}\u0000${l[1]}`, [l[0], l[1]])
    }
    // Library loads become files once a loader's template is known (it may be read late).
    for (const [stem, name] of libRefs.values()) for (const fl of libraryFiles(stem, name, templates)) next.push(fl.toLowerCase())
    frontier = [...new Set(next)].filter((n) => !seen.has(n))
  }
  saveDisk()
  return aggregate(files, key)
}

function aggregate(files: { path: string; facts: FileFacts }[], cacheKey: string): SrcIndex {
  const setters = resolveSetters(files.flatMap((x) => x.facts.setters))
  const keys = new Map<string, SrcKey>()
  const searchAlso: Record<string, string[]> = {}
  const options: Record<string, string[]> = {}
  const cmds: Record<string, string> = {}
  const internals = new Set<string>()
  const vocab: Record<string, Set<string>> = {}
  const defs: Record<string, string> = {}
  const xkvPrefixes: Record<string, Set<string>> = {}
  const keywords: Record<string, string[]> = {}
  const usage = emptyUsage()
  // Key paths that start at a setter ("\u0001tikzset/every node") get its base path.
  const resolve = (p: string): string | null => {
    if (!p.startsWith('\u0001')) return p
    const slash = p.indexOf('/')
    const base = setters['\\' + p.slice(1, slash < 0 ? undefined : slash)]
    return base ? joinPath(base, slash < 0 ? '' : p.slice(slash + 1)) : null
  }
  for (const { path, facts } of files) {
    for (const d of facts.defs) defs[d] ??= stemOf(path)
    for (const [p, fam] of facts.xkvFams) (xkvPrefixes[p] ??= new Set()).add(fam)
    for (const k0 of facts.keys) {
      const p = resolve(k0.p)
      if (!p || p === '/') continue
      const k = p === k0.p ? k0 : { ...k0, p }
      const old = keys.get(k.p)
      if (!old || (old.k === 'flag' && k.k !== 'flag')) keys.set(k.p, k)
    }
    for (const [from0, to] of facts.searchAlso) {
      const from = resolve(from0)
      if (from) searchAlso[from] = [...new Set([...(searchAlso[from] ?? []), ...to])]
    }
    if (facts.options.length) {
      const pkg = basename(path).replace(/\.(sty|cls)$/i, '')
      options[pkg] = [...new Set([...(options[pkg] ?? []), ...facts.options])]
    }
    for (const [c, sig] of facts.commands) if (!cmds[c]) cmds[c] = sig
    facts.internals.forEach((c) => internals.add(c))
    for (const [k, ws] of facts.vocab) {
      vocab[k] ??= new Set()
      ws.forEach((w) => vocab[k].add(w))
    }
    if (facts.keywords.length) keywords[stemOf(path)] = facts.keywords
    mergeUsage(usage, facts.usage)
  }
  // Named things by kind, most often declared first.
  const allDecls = files.flatMap((x) => x.facts.decls)
  const kindOf = unifyDeclarers(allDecls.map((d) => d[0]))
  const counts = new Map<string, Map<string, number>>()
  for (const [d, n] of allDecls) {
    const k = kindOf.get(d)
    if (!k) continue
    const m = counts.get(k) ?? new Map<string, number>()
    m.set(n, (m.get(n) ?? 0) + 1)
    counts.set(k, m)
  }
  const names: Record<string, string[]> = {}
  for (const [k, m] of counts) names[k] = [...m].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 400)
  // Children of "is choice" keys are its values.
  const all = [...keys.values()]
  for (const k of all) {
    if (k.k !== 'choice') continue
    const pre = k.p + '/'
    const ch = all.filter((c) => c.p.startsWith(pre) && !c.p.slice(pre.length).includes('/')).map((c) => c.p.slice(pre.length))
    if (ch.length) {
      k.c = ch.slice(0, 60)
      for (const c of ch) {
        const child = keys.get(pre + c)
        if (child) child.h = true
      }
    }
  }
  const index: SrcIndex = {
    keys: [...keys.values()],
    searchAlso,
    options,
    commands: cmds,
    internals: [...internals].slice(0, 40000),
    names,
    setters,
    keywords,
    usage,
    vocab: Object.fromEntries(Object.entries(vocab).map(([k, s]) => [k, [...s].slice(0, 60)])),
    defs,
    xkvPrefixes: Object.fromEntries(Object.entries(xkvPrefixes).map(([p, s]) => [p, [...s]])),
    files: files.length
  }
  resultCache.set(cacheKey, { at: Date.now(), index })
  return index
}
