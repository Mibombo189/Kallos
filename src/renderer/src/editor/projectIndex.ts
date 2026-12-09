// Lightweight index of project facts used by completion, outline and the agent:
// labels, bibliography keys, key styles (name/.style), macros, packages, and the
// generic declarations and usage the completion registry reads (registry.ts).

import type { FileNode } from '@shared/types'
import { api } from '../api'
import { extname, key } from '../util/paths'
import { declKind, emptyUsage, mergeUsage, scanDecls, scanLibraryRefs, scanUsage, type Usage } from '@shared/latexScan'
import { maskCommentsLight } from './text'
import { parseBib, plainBib, shortAuthors } from '@shared/bib'

export interface BibBrief {
  key: string
  type: string
  /** Short form for display: "Knuth", "Knuth and Lamport", "Knuth et al." */
  short: string
  /** Every author (or editor), plain text, for search. */
  authors: string
  title: string
  year: string
}

export interface FileFacts {
  labels: { name: string; line: number }[]
  bibKeys: string[]
  /** .bib entries (and ibitem keys) for the References panel and cite completion. */
  bibEntries: BibBrief[]
  /** Key styles defined with the pgfkeys syntax name/.style=... */
  styles: string[]
  commands: { name: string; args: number }[]
  packages: string[]
  /** Library loads: [stem, name, loader], e.g. ["tikz", "calc", "\\usetikzlibrary"]. */
  libraries: [string, string, string][]
  documentClass: string | null
  /** Options each package was loaded with, e.g. circuitikz -> [american, siunitx]. */
  packageOptions: Record<string, string[]>
  /** Declarations [declarer, name] (see latexScan.scanDecls): \definecolor{myred}, colormap={mymap}{...}. */
  decls: [string, string][]
  /** Other "\cmd{name}" calls, resolved through the completion files' definers (\tikzstyle{name}, \newtheorem{thm}). */
  calls: [string, string][]
  /** "\cmd{\name}" calls, for command definers such as \DeclareMathOperator{\Tr}. */
  cmdCalls: [string, string, number][]
  /** Names given with name=... (nodes, boxes, ...). */
  nodes: string[]
  usage: Usage
  /** Macros with @ defined in the project (\def\my@macro). */
  internals: string[]
}

const facts = new Map<string, FileFacts>()
let version = 0

function empty(): FileFacts {
  return {
    labels: [],
    bibKeys: [],
    bibEntries: [],
    styles: [],
    commands: [],
    packages: [],
    libraries: [],
    documentClass: null,
    packageOptions: {},
    decls: [],
    calls: [],
    cmdCalls: [],
    nodes: [],
    usage: emptyUsage(),
    internals: []
  }
}

function lineAt(text: string, offset: number): number {
  let n = 1
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) n++
  return n
}

function splitList(s: string): string[] {
  return s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
}

export function indexText(path: string, text: string): void {
  const f = empty()
  const ext = extname(path)
  if (ext === '.bib') {
    for (const e of parseBib(text)) {
      const who = e.fields.author ?? e.fields.editor
      f.bibKeys.push(e.key)
      f.bibEntries.push({ key: e.key, type: e.type, short: shortAuthors(who), authors: plainBib(who), title: plainBib(e.fields.title), year: (e.fields.year ?? e.fields.date ?? '').slice(0, 4) })
    }
  } else {
    const t = maskCommentsLight(text)
    for (const m of t.matchAll(/\\label\s*\{([^}]+)\}/g)) f.labels.push({ name: m[1], line: lineAt(t, m.index!) })
    for (const m of t.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      f.bibKeys.push(m[1])
      f.bibEntries.push({ key: m[1], type: 'bibitem', short: '', authors: '', title: '', year: '' })
    }
    // name/.style=, name/.append style=, ... (pgfkeys syntax)
    for (const m of t.matchAll(/([A-Za-z][\w .-]*?)\s*\/\.(?:style|append style|prefix style|style \d+ args|style n args|code)\b/g)) {
      const name = m[1].trim().replace(/^.*[,[{]\s*/, '')
      if (name && name.length < 60) f.styles.push(name)
    }
    for (const m of t.matchAll(/\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand)\*?\s*\{?(\\[A-Za-z@]+)\}?(?:\s*\[(\d)\])?/g)) {
      f.commands.push({ name: m[1], args: m[2] ? Number(m[2]) : 0 })
    }
    for (const m of t.matchAll(/\\(?:NewDocumentCommand|DeclareDocumentCommand)\s*\{?(\\[A-Za-z@]+)\}?/g)) f.commands.push({ name: m[1], args: 0 })
    for (const m of t.matchAll(/\\([A-Za-z]+)\*?\s*\{\s*(\\[A-Za-z@]+)\s*\}(?:\s*\[(\d)\])?/g)) if (f.cmdCalls.length < 2000) f.cmdCalls.push([m[1], m[2], m[3] ? Number(m[3]) : 0])
    for (const m of t.matchAll(/\\(?:usepackage|RequirePackage)(?:\[([^\]]*)\])?\s*\{([^}]+)\}/g)) {
      const names = splitList(m[2])
      f.packages.push(...names)
      if (m[1]) for (const n of names) f.packageOptions[n] = [...(f.packageOptions[n] ?? []), ...splitList(m[1]).map((o) => o.replace(/\s*=.*$/, ''))]
    }
    f.libraries = scanLibraryRefs(t)
    f.decls = scanDecls(t)
    for (const m of t.matchAll(/\\([A-Za-z]+)\*?\s*(?:\[[^\]]*\]\s*)?\{\s*([A-Za-z][\w .:*-]{0,40}?)\s*\}/g)) {
      if (!declKind(m[1]) && f.calls.length < 4000) f.calls.push([m[1], m[2]])
    }
    for (const m of t.matchAll(/[[,]\s*name\s*=\s*([A-Za-z][\w-]*)/g)) f.nodes.push(m[1])
    f.usage = scanUsage(t)
    for (const m of t.matchAll(/\\(?:def|edef|gdef|xdef|let|newcommand|renewcommand|providecommand|newdimen|newcount|newskip|newtoks|newif|newlength)\*?\s*\{?\s*(\\[A-Za-z@]*@[A-Za-z@]*)/g)) f.internals.push(m[1])
    const dc = /\\documentclass(?:\[[^\]]*\])?\s*\{([^}]+)\}/.exec(t)
    if (dc) f.documentClass = dc[1].trim()
  }
  facts.set(key(path), f)
  version++
}

export function removeFile(path: string): void {
  facts.delete(key(path))
  version++
}

export function indexVersion(): number {
  return version
}

let mergedCache: { v: number; facts: FileFacts } | null = null

export function merged(): FileFacts {
  if (mergedCache && mergedCache.v === version) return mergedCache.facts
  const m = empty()
  for (const f of facts.values()) {
    m.labels.push(...f.labels)
    m.bibKeys.push(...f.bibKeys)
    m.bibEntries.push(...f.bibEntries)
    m.styles.push(...f.styles)
    m.commands.push(...f.commands)
    m.packages.push(...f.packages)
    m.libraries.push(...f.libraries)
    m.documentClass ??= f.documentClass
    for (const [k, v] of Object.entries(f.packageOptions)) m.packageOptions[k] = [...(m.packageOptions[k] ?? []), ...v]
    m.decls.push(...f.decls)
    m.calls.push(...f.calls)
    m.cmdCalls.push(...f.cmdCalls)
    m.nodes.push(...f.nodes)
    mergeUsage(m.usage, f.usage)
    m.internals.push(...f.internals)
  }
  const uniq = <T>(a: T[]): T[] => [...new Set(a)]
  const uniqBy = <T>(a: T[]): T[] => [...new Map(a.map((x) => [JSON.stringify(x), x])).values()]
  m.bibKeys = uniq(m.bibKeys)
  m.bibEntries = [...new Map(m.bibEntries.map((e) => [e.key, e])).values()]
  m.styles = uniq(m.styles)
  m.packages = uniq(m.packages)
  m.libraries = uniqBy(m.libraries)
  m.decls = uniqBy(m.decls)
  m.calls = uniqBy(m.calls)
  m.cmdCalls = uniqBy(m.cmdCalls)
  m.nodes = uniq(m.nodes)
  m.internals = uniq(m.internals)
  mergedCache = { v: version, facts: m }
  return m
}

const INDEXED = new Set(['.tex', '.sty', '.cls', '.bib', '.ltx', '.tikz'])

export function listFiles(tree: FileNode | null, filter?: (p: string) => boolean): string[] {
  const out: string[] = []
  const walk = (n: FileNode): void => {
    if (n.type === 'file') {
      if (!filter || filter(n.path)) out.push(n.path)
    } else n.children?.forEach(walk)
  }
  if (tree) walk(tree)
  return out
}

export async function indexProject(tree: FileNode, getOpenText: (p: string) => string | undefined): Promise<void> {
  facts.clear()
  const files = listFiles(tree, (p) => INDEXED.has(extname(p))).slice(0, 400)
  await Promise.all(
    files.map(async (p) => {
      try {
        const text = getOpenText(p) ?? (await api.fs.read(p))
        if (text.length < 4_000_000) indexText(p, text)
      } catch {
        /* unreadable */
      }
    })
  )
  version++
}

export function isIndexable(p: string): boolean {
  return INDEXED.has(extname(p))
}
