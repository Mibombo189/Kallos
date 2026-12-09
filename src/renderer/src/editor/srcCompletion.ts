// Completion data read from the installed package sources (see main/srcindex.ts):
// deep option keys by key path, "/full/key/path" typing, which key directory a
// command's options belong to. Named things and usage live in registry.ts.

import type { SrcIndex, SrcIndexRequest, SrcKey } from '@shared/types'
import { api } from '../api'
import type { CwlKey } from './cwl'
import { merged } from './projectIndex'

let src: SrcIndex | null = null
let srcReqKey = ''
let loading: Promise<void> | null = null
/** Direct children by directory path, e.g. "/pgfplots/contour" -> [levels, number, ...]. */
let children = new Map<string, SrcKey[]>()
let byPath = new Map<string, SrcKey>()
const targetCache = new Map<string, string[]>()

export function srcIndex(): SrcIndex | null {
  return src
}

function request(): SrcIndexRequest {
  const f = merged()
  return { packages: f.packages, classes: f.documentClass ? [f.documentClass] : [], libraries: f.libraries.map(([stem, name]) => ({ stem, name })) }
}

/** Source keys by directory path. */
export function srcChildren(): Map<string, SrcKey[]> {
  return children
}

/** Load (or reuse) the source index for the packages the project uses. Never blocks completion for long. */
let forceNext = false

/** A package was installed: read the sources again on the next completion. */
export function invalidateSrcIndex(): void {
  srcReqKey = ''
  forceNext = true
  void refreshSrcIndex()
}

export function refreshSrcIndex(): Promise<void> {
  const req = request()
  const k = JSON.stringify(req)
  if (k === srcReqKey) return loading ?? Promise.resolve()
  srcReqKey = k
  const force = forceNext
  forceNext = false
  loading = api.tex
    .srcIndex({ ...req, force })
    .then((idx) => {
      if (!idx || srcReqKey !== k) return
      src = idx
      children = new Map()
      byPath = new Map()
      targetCache.clear()
      for (const key of idx.keys) {
        byPath.set(key.p, key)
        const dir = key.p.slice(0, key.p.lastIndexOf('/')) || '/'
        const arr = children.get(dir) ?? []
        arr.push(key)
        children.set(dir, arr)
      }
    })
    .catch(() => undefined)
    .finally(() => {
      loading = null
    })
  return loading
}

/** Wait briefly for the first index so the first completion is not empty. */
export async function srcReady(ms = 1500): Promise<void> {
  if (src || !loading) return
  await Promise.race([loading, new Promise((r) => setTimeout(r, ms))])
}

const leaf = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

function withSearchAlso(paths: string[]): string[] {
  const out = [...paths]
  for (let i = 0; i < out.length && out.length < 8; i++) {
    for (const s of src?.searchAlso[out[i]] ?? []) if (!out.includes(s)) out.push(s)
  }
  return out
}

/**
 * Key directories of the packages a target comes from, for targets the completion
 * files list no keys for (pst-fractal.cwl has "\psfractal[options%keyvals]" but no
 * key list). The packages are the ones whose completion files declare the target
 * and the source file that defines it; the directories with most of their keys win.
 */
function packageDirs(target: string, pkgs: string[]): string[] {
  if (!src) return []
  const want = new Set(pkgs.map((p) => p.replace(/^class-/, '')))
  const def = src.defs?.[target]
  if (def) want.add(def)
  if (!want.size) return []
  const count = new Map<string, number>()
  for (const k of src.keys) {
    if (k.h || !want.has(k.pkg)) continue
    const dir = k.p.slice(0, k.p.lastIndexOf('/')) || '/'
    count.set(dir, (count.get(dir) ?? 0) + 1)
  }
  return [...count]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([d]) => d)
}

/**
 * xkeyval families that share an explicit prefix are set by the same commands:
 * every PSTricks object takes all "psset" keys (linecolor from pstricks, xWidth
 * from pst-fractal, ...). The target's own families stay first.
 */
function withPrefixSiblings(paths: string[]): string[] {
  const out = [...paths]
  for (const p of paths) {
    const fam = /^\/xkv\/([^/]+)$/.exec(p)?.[1]
    if (!fam) continue
    for (const fams of Object.values(src?.xkvPrefixes ?? {})) {
      if (!fams.includes(fam)) continue
      for (const f of fams) if (!out.includes(`/xkv/${f}`)) out.push(`/xkv/${f}`)
    }
  }
  return out
}

/**
 * Which source key directories belong to a completion target: the path a setter
 * command hands its argument to (\tikzset -> /tikz, learned from its definition),
 * else the directories whose key names overlap most with the keys the completion
 * files list for the target, else the keys of the packages it comes from (`pkgs`:
 * completion files declaring it, and the source file defining it).
 */
export function basePathsFor(target: string, cwlKeyNames: string[], pkgs: string[] = []): string[] {
  const hit = targetCache.get(target)
  if (hit) return hit
  if (!src) return []
  const pkgOpt = /^\\usepackage\/(.+)$/.exec(target)
  if (pkgOpt) {
    targetCache.set(target, [])
    return []
  }
  const setter = src.setters[target]
  if (setter && children.has(setter)) {
    const out = withSearchAlso([setter])
    targetCache.set(target, out)
    return out
  }
  const names = new Set(cwlKeyNames.map((n) => n.replace(/^\/[^/]+\//, '').replace(/=.*$/, '').trim()))
  const scored: [string, number][] = []
  if (names.size >= 3) {
    for (const [dir, kids] of children) {
      if (kids.length < 4) continue
      let n = 0
      for (const k of kids) if (names.has(leaf(k.p))) n++
      if (n >= 3 && n / Math.min(names.size, kids.length) >= 0.15) scored.push([dir, n])
    }
  }
  scored.sort((a, b) => b[1] - a[1])
  let paths = scored.slice(0, 3).map((s) => s[0])
  if (!paths.length && names.size < 3) paths = packageDirs(target, pkgs)
  const out = withSearchAlso(withPrefixSiblings(paths.filter((p) => children.has(p))))
  targetCache.set(target, out)
  return out
}

export function toCwlKey(k: SrcKey): CwlKey {
  return {
    name: leaf(k.p),
    flag: k.k === 'flag' || k.k === 'bool' || !!k.d,
    choices: k.k === 'bool' ? ['true', 'false'] : k.c,
    takesOptions: k.k === 'style' ? true : undefined,
    pkg: k.pkg
  }
}

function keysIn(paths: string[]): CwlKey[] {
  const out: CwlKey[] = []
  const seen = new Set<string>()
  for (const p of paths) {
    for (const k of children.get(p) ?? []) {
      const n = leaf(k.p)
      if (k.h || seen.has(n) || n.startsWith('.') || n.startsWith('@')) continue
      seen.add(n)
      out.push(toCwlKey(k))
    }
  }
  return out
}

export type SrcResult = { kind: 'keys'; keys: CwlKey[]; specific?: boolean } | { kind: 'values'; values: string[] } | { kind: 'none' } | null

/**
 * Follow the chain of enclosing keys through the source key tree.
 * `groups` holds, per chain key, how many {...} groups of its value come before the cursor's group.
 */
export function srcResolve(paths: string[], chain: string[], groups: number[], mode: 'key' | 'value', key?: string): SrcResult {
  if (!src || !paths.length) return null
  let cur = paths
  for (let i = 0; i < chain.length; i++) {
    const k = chain[i].replace(/^\/+/, '')
    if (/\/\.(style|append style|prefix style|estyle|style \d+ args|style n args|default)$/.test(k)) continue
    if (/\/\.(code|ecode|initial|store in|estore in|is choice|is if)/.test(k)) return { kind: 'none' }
    const abs = chain[i].startsWith('/') ? [chain[i].replace(/\/+$/, '')] : []
    // A later group of a multi-group value, e.g. colormap={name}{rgb255=(..) ...}.
    if ((groups[i] ?? 0) > 0) {
      const words = src.vocab[leaf(k)] ?? src.vocab[k]
      if (words?.length && i === chain.length - 1) {
        return mode === 'key' ? { kind: 'keys', keys: words.map((w) => ({ name: w, flag: false, placeholder: '(…)', pkg: leaf(k) + ' spec' })), specific: true } : { kind: 'none' }
      }
    }
    const next: string[] = [...abs.filter((a) => children.has(a))]
    for (const p of cur) {
      if (children.has(`${p}/${k}`)) next.push(`${p}/${k}`)
      else {
        const first = k.split(' ')[0]
        if (first !== k && children.has(`${p}/${first}`)) next.push(`${p}/${first}`)
      }
    }
    if (next.length) {
      cur = withSearchAlso([...new Set(next)])
      continue
    }
    const def = cur.map((p) => byPath.get(`${p}/${k}`)).find(Boolean)
    if (def?.k === 'style' || /(style|options)$/.test(k)) continue
    if (def) return { kind: 'none' } // the value is data (numbers, text, ...)
  }
  if (mode === 'value') {
    const def = cur.map((p) => byPath.get(`${p}/${(key ?? '').trim()}`)).find(Boolean)
    if (def?.k === 'bool') return { kind: 'values', values: ['true', 'false'] }
    if (def?.c?.length) return { kind: 'values', values: def.c }
    return null
  }
  return { kind: 'keys', keys: keysIn(cur), specific: cur.some((p) => !paths.includes(p)) }
}

/** Typing a full key path: "/pgf/number format/" lists what is under it, like folders. */
export function pathItems(prefix: string): { label: string; folder: boolean; key?: CwlKey }[] {
  if (!src) return []
  const dir = prefix.slice(0, prefix.lastIndexOf('/') + 1) || '/'
  const dirNorm = dir.replace(/\s*\/\s*/g, '/')
  const out = new Map<string, { label: string; folder: boolean; key?: CwlKey }>()
  for (const k of src.keys) {
    if (k.h || !k.p.startsWith(dirNorm)) continue
    const rest = k.p.slice(dirNorm.length)
    const seg = rest.split('/')[0]
    if (!seg || seg.startsWith('.') || seg.startsWith('@')) continue
    const isFolder = rest.includes('/')
    const label = dirNorm + seg + (isFolder ? '/' : '')
    if (!out.has(label) || (!isFolder && out.get(label)!.folder)) out.set(label, { label, folder: isFolder, key: isFolder ? undefined : { ...toCwlKey(k), name: dirNorm + seg } })
    if (out.size > 800) break
  }
  return [...out.values()].sort((a, b) => Number(b.folder) - Number(a.folder) || a.label.localeCompare(b.label))
}

// ------------------------------------------------------------ commands

/** Commands whose name is a single symbol: \\, \[, \{, \,, ... */
export const SYMBOL_COMMANDS: { name: string; snippet?: string; detail: string }[] = [
  { name: '\\\\', detail: 'line break' },
  { name: '\\\\*', detail: 'line break, no page break' },
  { name: '\\[', snippet: '\\[\n\t$0\n\\]', detail: 'display math \\[ … \\]' },
  { name: '\\]', detail: 'end display math' },
  { name: '\\(', snippet: '\\($0\\)', detail: 'inline math \\( … \\)' },
  { name: '\\)', detail: 'end inline math' },
  { name: '\\{', detail: 'literal {' },
  { name: '\\}', detail: 'literal }' },
  { name: '\\%', detail: 'percent sign' },
  { name: '\\$', detail: 'dollar sign' },
  { name: '\\&', detail: 'ampersand' },
  { name: '\\#', detail: 'hash sign' },
  { name: '\\_', detail: 'underscore' },
  { name: '\\,', detail: 'thin space' },
  { name: '\\;', detail: 'thick space (math)' },
  { name: '\\:', detail: 'medium space (math)' },
  { name: '\\!', detail: 'negative thin space (math)' },
  { name: '\\ ', detail: 'normal space after a command' },
  { name: '\\|', detail: 'double vertical bar ‖' },
  { name: '\\@', detail: 'spacing after a sentence-ending capital' },
  { name: '\\/', detail: 'italic correction' },
  { name: '\\-', detail: 'discretionary hyphen' },
  { name: "\\'", snippet: "\\\\'{$1}", detail: 'acute accent á' },
  { name: '\\`', snippet: '\\\\`{$1}', detail: 'grave accent à' },
  { name: '\\^', snippet: '\\\\^{$1}', detail: 'circumflex â' },
  { name: '\\~', snippet: '\\\\~{$1}', detail: 'tilde ã' },
  { name: '\\"', snippet: '\\\\"{$1}', detail: 'umlaut ä' },
  { name: '\\=', snippet: '\\\\={$1}', detail: 'macron ā' },
  { name: '\\.', snippet: '\\\\.{$1}', detail: 'dot accent ȧ' }
]

/** Internal (@) macros for \makeatletter regions: project definitions and package sources. */
export function internalCommands(): string[] {
  return [...new Set([...merged().internals, ...(src?.internals ?? [])])]
}

/** Public commands of the package sources with their argument signature, e.g. "\\foo" -> "[opt]{arg2}". */
export function srcCommands(): Record<string, string> {
  return src?.commands ?? {}
}

/** Options a package declares in its source (for \usepackage[...]{pkg}). */
export function packageOptions(pkg: string): string[] {
  return src?.options[pkg] ?? []
}
