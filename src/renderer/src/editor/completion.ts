// Completion, hover and package bookkeeping for LaTeX documents.

import type * as Monaco from 'monaco-editor'
import { api } from '../api'
import { getState } from '../store'
import { dirname, extname, relative, stripExt } from '../util/paths'
import { kindTier, normKind } from '@shared/latexScan'
import type { DocKey } from '@shared/types'
import { parseCwl, toSnippet, type CwlCommand, type CwlKey, type CwlPackage } from './cwl'
import { CODE_HANDLER, keyvalContext, STYLE_HANDLER, type KeyvalContext } from './keyvals'
import { buildFamilies } from './families'
import {
  basePathsFor,
  internalCommands,
  packageOptions,
  pathItems,
  refreshSrcIndex,
  srcCommands,
  srcIndex,
  srcReady,
  srcResolve,
  SYMBOL_COMMANDS
} from './srcCompletion'
import {
  keysForNamed,
  namesOf,
  parenContext,
  parenItems,
  dotNames,
  projectEnvs,
  punctContext,
  punctItem,
  punctNames,
  setCwlFacts,
  statementWordContext,
  statementWords,
  valuesForKey
} from './registry'
import { listFiles, merged } from './projectIndex'
import { beginIndent, openEnvs } from './text'
import type { ProseRules } from './prose'
import { familyMember, familyValues, nameIndex, placeholderStem, targetValues, type PackageFolder } from './placeholders'

/** Sample lengths for keys that take a length (TeX units, not package data). */
const LENGTH_SAMPLES = ['0.4pt', '1pt', '2pt', '1mm', '0.5cm', '1cm', '\\linewidth', '0.8\\linewidth']
/** The standard LaTeX classes, listed before the classes that have completion files. */
const STANDARD_CLASSES = ['article', 'report', 'book', 'letter', 'slides', 'minimal']

// ---------------------------------------------------------------- packages

const BASE_CWLS = ['tex', 'latex-document', 'latex-dev']
const loaded = new Map<string, CwlPackage>()
let available = new Set<string>()
let activeNames: string[] = []
let activeKey = ''

interface ActiveSet {
  commands: CwlCommand[]
  envs: CwlCommand[]
  keysByTarget: Map<string, CwlKey[]>
  /** All keys of the "key family" a target belongs to (see rebuildActive). */
  familyByTarget: Map<string, CwlKey[]>
  /** Targets whose family uses pgfkeys-style handlers (name/.style), so user styles apply. */
  styleTargets: Set<string>
}
let active: ActiveSet = { commands: [], envs: [], keysByTarget: new Map(), familyByTarget: new Map(), styleTargets: new Set() }

export async function initCompletionData(): Promise<void> {
  available = new Set(await api.completion.list())
}

/** Package names for \usepackage completion (no classes, kernels or package libraries). */
export function availablePackages(): string[] {
  return [...available].filter((n) => !/^(class-|latex-|tex$)/.test(n) && !/^\w+library[\w.]+$/.test(n)).sort()
}

async function loadPkg(name: string, seen: Set<string>): Promise<void> {
  if (seen.has(name)) return
  seen.add(name)
  let pkg = loaded.get(name)
  if (!pkg) {
    if (!available.has(name)) return
    const text = await api.completion.load(name)
    if (!text) return
    pkg = parseCwl(name, text)
    loaded.set(name, pkg)
  }
  const opts = merged().packageOptions[name] ?? []
  const extra = pkg.optIncludes.filter((o) => opts.includes(o.opt)).map((o) => o.name)
  await Promise.all([...pkg.includes, ...extra].map((i) => loadPkg(i, seen)))
}

function wantedCwls(): string[] {
  const f = merged()
  const names = [...BASE_CWLS]
  if (f.documentClass) names.push(`class-${f.documentClass}`)
  names.push(...f.packages)
  return [...new Set(names)]
}

/**
 * Completion files of library loads: "<stem>library<name>" (\usetikzlibrary{calc} ->
 * tikzlibrarycalc) or "<package>library<name>" for the package whose completion file
 * declares the loader (\UseTblrLibrary is tabularray's -> tabularraylibrarybooktabs).
 */
function libraryCwls(seen: Set<string>): string[] {
  const out: string[] = []
  for (const [stem, name, loader] of merged().libraries) {
    const owners = [...seen].filter((n) => loaded.get(n)?.commands.some((c) => c.name === loader))
    for (const c of [`${stem}library${name}`, ...owners.map((o) => `${o}library${name}`)]) if (available.has(c)) out.push(c)
  }
  return out
}

/** The folder of the package a completion file describes (main/tex.ts); misses are asked again after a minute. */
const NO_FOLDER: PackageFolder = { files: [], stems: [] }
const pkgFolders = new Map<string, { at: number; folder: Promise<PackageFolder> }>()
function packageFolder(cwl: string): Promise<PackageFolder> {
  const c = pkgFolders.get(cwl)
  if (c && Date.now() - c.at < 60_000) return c.folder
  const folder = api.tex.packageFolder(cwl).catch(() => NO_FOLDER)
  pkgFolders.set(cwl, { at: Date.now(), folder })
  // Found folders stay; an empty answer expires so a later install is seen.
  void folder.then((f) => f.files.length && pkgFolders.set(cwl, { at: Infinity, folder }))
  return folder
}

/**
 * Completion files of family members the project names: "\usetheme{Madrid}" ->
 * beamerthemeMadrid, which holds the theme's options (placeholders.ts).
 * shortcut: the project index records the first {argument} of a call only, so a family in a later argument is not loaded.
 */
async function familyCwls(): Promise<string[]> {
  const out = new Set<string>()
  const byName = commandsByName()
  const index = nameIndex(available)
  for (const [cmd, value] of merged().calls) {
    for (const c of byName.get('\\' + cmd) ?? []) {
      const stem = c.args[0] === undefined ? '' : placeholderStem(c.args[0])
      const member = stem.length >= 4 ? familyMember(stem, value, index) : undefined
      if (!member || out.has(member)) continue
      if (familyValues(stem, await packageFolder(c.pkg), available).some((x) => x.toLowerCase() === value.toLowerCase())) out.add(member)
    }
  }
  return [...out].sort()
}

let baseNames: string[] = []
let familyKey = ''

/** Load cwls for the packages the project uses (cheap when nothing changed). */
export async function refreshActivePackages(): Promise<void> {
  void refreshSrcIndex()
  const names = wantedCwls()
  const k = names.join('|') + '#' + JSON.stringify(merged().packageOptions) + '#' + JSON.stringify(merged().libraries)
  if (k !== activeKey) {
    const seen = new Set<string>()
    await Promise.all(names.map((n) => loadPkg(n, seen)))
    await Promise.all(libraryCwls(seen).map((n) => loadPkg(n, seen)))
    activeKey = k
    familyKey = ''
    baseNames = activeNames = [...seen].filter((n) => loaded.has(n))
    rebuildActive()
  }
  const fam = await quick(familyCwls(), null, 800)
  if (fam && fam.join('|') !== familyKey) {
    familyKey = fam.join('|')
    const seen = new Set(baseNames)
    await Promise.all(fam.map((n) => loadPkg(n, seen)))
    activeNames = [...seen].filter((n) => loaded.has(n))
    rebuildActive()
  }
}

/** Argument names that hold prose ("text", "title", "%text"); everything else (labels, keys, files, options) is not. */
const PROSE_ARG = /%(text|title|plain)\b|^(.*\btext\b.*|title|short title|caption|content|footnote|heading|subtitle|description)$/i

let byNameMemo: { at: ActiveSet; m: Map<string, CwlCommand[]> } | null = null
/** Signatures of the loaded commands by name. */
function commandsByName(): Map<string, CwlCommand[]> {
  if (byNameMemo?.at === active) return byNameMemo.m
  const m = new Map<string, CwlCommand[]>()
  for (const c of active.commands) m.set(c.name, [...(m.get(c.name) ?? []), c])
  byNameMemo = { at: active, m }
  return m
}

let proseMemo: { at: ActiveSet; rules: ProseRules } | null = null
/** What spell check reads, from the completion files of the loaded packages. */
export function proseRules(): ProseRules {
  if (proseMemo?.at === active) return proseMemo.rules
  const byName = commandsByName()
  const envs = new Map<string, CwlCommand[]>()
  for (const c of active.envs) envs.set(c.env!, [...(envs.get(c.env!) ?? []), c])
  const rules: ProseRules = {
    argIsProse(cmd, i) {
      const env = /^\\begin\{(.+)\}$/.exec(cmd)
      const defs = env ? envs.get(env[1]) : byName.get(cmd)
      // Unknown macros: their argument is usually text. Environment arguments are specs (tabular columns).
      if (!defs?.length) return !env
      const args = defs.map((d) => d.args[i]).filter((a): a is string => a !== undefined)
      if (!args.length) return !env
      return args.some((a) => PROSE_ARG.test(a.replace(/%<|%>/g, '').trim()))
    },
    envKind(env) {
      const cls = (envs.get(env) ?? []).map((d) => d.cls)
      // TeXstudio contexts: \math… for math, \picture… for drawings (tikzpicture); flag V = verbatim.
      if (cls.some((c) => /\\(math|picture)/.test(c))) return 'math'
      if (cls.some((c) => /^[^\\/]*V/.test(c))) return 'verbatim'
      return 'text'
    },
    inlineVerbatim(cmd) {
      // Signatures such as \verb|text|: the argument is delimited by a character, not braces.
      return (byName.get(cmd) ?? []).some((c) => /^[|!+"]/.test(c.signature.slice(c.name.length)))
    }
  }
  proseMemo = { at: active, rules }
  return rules
}

/** True when a package or class the project loads defines the environment. The base lists do not
 *  count: latex-document.cwl also carries common package environments (amsmath's pmatrix). */
export function envDefined(name: string): boolean {
  return active.envs.some((e) => e.env === name && !BASE_CWLS.includes(e.pkg))
}

function rebuildActive(): void {
  const commands: CwlCommand[] = []
  const envs: CwlCommand[] = []
  const keysByTarget = new Map<string, CwlKey[]>()
  const pkgs = activeNames.map((n) => loaded.get(n)!).filter(Boolean)
  const optsOf = merged().packageOptions
  for (const p of pkgs) {
    const opts = optsOf[p.name] ?? []
    for (const c of p.commands) if (!c.opt || opts.includes(c.opt)) (c.env ? envs : commands).push(c)
    for (const b of p.keyvals) {
      if (b.opt && !opts.includes(b.opt)) continue
      for (const t of b.targets) {
        const arr = keysByTarget.get(t) ?? []
        arr.push(...b.keys)
        keysByTarget.set(t, arr)
      }
    }
  }
  const fam = buildFamilies(pkgs, (n) => loaded.get(n)?.includes ?? [])
  active = { commands, envs, keysByTarget, ...fam }
  setCwlFacts(pkgs, [...commands, ...envs], optsOf)
}

// ---------------------------------------------------------------- keyval resolution

type KeyCtx = { kind: 'keys'; keys: CwlKey[] } | { kind: 'values'; key: CwlKey | null; keyName: string } | { kind: 'none' }

function familyOf(target: string): CwlKey[] {
  return active.familyByTarget.get(target) ?? active.keysByTarget.get(target) ?? []
}

function dedupe(keys: CwlKey[]): CwlKey[] {
  const m = new Map<string, CwlKey>()
  for (const k of keys) {
    const old = m.get(k.name)
    if (!old) m.set(k.name, k)
    // "draw" and "draw=#%color" are one key that may stand alone and knows its values.
    else if (old.flag && !k.flag && !old.special && !old.choices?.length && !old.placeholder) {
      m.set(k.name, { ...old, special: k.special, choices: k.choices, placeholder: k.placeholder, length: k.length })
    }
  }
  return [...m.values()]
}

/** Drop a leading pgfkeys path such as "/tikz/" or "/tcb/". */
function stripPath(k: string): string {
  return k.replace(/^\/[^/=]+\//, '').trim()
}

function findKey(keys: CwlKey[], name: string): CwlKey | undefined {
  const n = stripPath(name)
  return keys.find((k) => k.name === n) ?? keys.find((k) => k.name.replace(/=.*$/, '') === n)
}

function userStyleKeys(): CwlKey[] {
  return merged().styles.map((s) => ({ name: s, flag: true, pkg: 'project style' }))
}

/** Completion files (packages) that declare a command or "\begin{env}" target. */
function targetPackages(target: string): string[] {
  const env = /^\\begin\{(.+)\}$/.exec(target)?.[1]
  const defs = env ? active.envs.filter((c) => c.env === env) : active.commands.filter((c) => c.name === target)
  return [...new Set(defs.map((c) => c.pkg))]
}

/** A target has options of its own: the completion files list keys for it, or a source sets or defines it next to keys. */
function hasOptions(target: string): boolean {
  const src = srcIndex()
  return !!(active.keysByTarget.get(target)?.length || active.familyByTarget.get(target)?.length || src?.setters[target] || src?.defs[target])
}

export function resolveKeyCtx(ctx0: KeyvalContext): KeyCtx {
  // node[...] uses \node's options; edge[...] (no \edge with options) those of the statement.
  const ctx = ctx0.alt && !hasOptions(ctx0.target) ? { ...ctx0, target: ctx0.alt } : ctx0
  const cwlRes = resolveCwlKeyCtx(ctx)
  const cwlNames = dedupe([...(active.keysByTarget.get(ctx.target) ?? []), ...familyOf(ctx.target)]).map((k) => k.name)
  const pkgOpt = /^\\usepackage\/(.+)$/.exec(ctx.target)
  if (pkgOpt && ctx.mode === 'key' && !ctx.chain.length) {
    const extra = packageOptions(pkgOpt[1]).map((o): CwlKey => ({ name: o, flag: true, pkg: pkgOpt[1] }))
    const base = cwlRes.kind === 'keys' ? cwlRes.keys : []
    return { kind: 'keys', keys: dedupe([...base, ...extra]) }
  }
  // A braced value the completion files say holds named things (">={Latex}"): that beats a source guess.
  if (cwlRes.kind === 'values' && ctx.mode === 'key') return cwlRes
  const srcRes = srcResolve(basePathsFor(ctx.target, cwlNames, targetPackages(ctx.target)), ctx.chain, ctx.chainGroups, ctx.mode, ctx.key)
  if (!srcRes) return cwlRes
  if (srcRes.kind === 'keys') {
    // The source says these are keys (e.g. contour gnuplot={levels=...}); add what the completion files know.
    const base = cwlRes.kind === 'keys' ? cwlRes.keys : []
    // A more specific family from the sources (contour gnuplot={...} -> contour/...) comes first.
    if (srcRes.specific) return { kind: 'keys', keys: ctx.chainGroups[ctx.chainGroups.length - 1] ? srcRes.keys : dedupe([...srcRes.keys, ...base]) }
    return { kind: 'keys', keys: dedupe([...base, ...srcRes.keys]) }
  }
  if (srcRes.kind === 'values') {
    if (cwlRes.kind === 'values' && (cwlRes.key?.choices?.length || cwlRes.key?.special)) return cwlRes
    return { kind: 'values', key: { name: ctx.key ?? '', flag: false, choices: srcRes.values, pkg: 'package source' }, keyName: ctx.key ?? '' }
  }
  return cwlRes.kind === 'keys' ? cwlRes : srcRes.kind === 'none' && cwlRes.kind === 'none' ? cwlRes : cwlRes
}

function resolveCwlKeyCtx(ctx: KeyvalContext): KeyCtx {
  const base = dedupe([...(active.keysByTarget.get(ctx.target) ?? []), ...familyOf(ctx.target)])
  const family = familyOf(ctx.target)
  let keys = base
  for (const [i, k] of ctx.chain.entries()) {
    if (CODE_HANDLER.test(k)) return { kind: 'none' }
    // A later group of "key={a}{b}": completion files describe the first group only; the sources know the rest.
    if ((ctx.chainGroups[i] ?? 0) > 0) return { kind: 'none' }
    if (STYLE_HANDLER.test(k)) {
      keys = family.length ? family : base
      continue
    }
    const def = findKey(keys, k)
    if (def?.takesOptions || /(style|options)$/.test(stripPath(k))) {
      keys = dedupe([...family, ...keys.filter((x) => x.pkg !== 'project style')])
      continue
    }
    // ">={Latex}": a braced value of a key whose values are named things.
    if (def && (def.choices?.length || def.special || valuesForKey(k, def).length)) return { kind: 'values', key: def, keyName: k }
    if (def) return { kind: 'none' } // value is data, e.g. xtick={0,1,2}
    keys = family.length ? family : base // unknown key: assume a user style / class list
  }
  keys = dedupe([...keys, ...(active.styleTargets.has(ctx.target) ? userStyleKeys() : [])])
  if (ctx.mode === 'value') return { kind: 'values', key: findKey(keys, ctx.key ?? '') ?? null, keyName: ctx.key ?? '' }
  return { kind: 'keys', keys }
}

/** Values for a key: its choices, the names of the kind it stands for (registry.ts), sample lengths for length keys. */
function valuesFor(key: CwlKey | null, keyName: string): string[] {
  const out = new Set<string>(key?.choices ?? [])
  for (const v of valuesForKey(stripPath(keyName), key)) out.add(v)
  if (key?.length) LENGTH_SAMPLES.forEach((u) => out.add(u))
  return [...out]
}

// ---------------------------------------------------------------- providers

/** Packages whose manuals may document what the project uses. */
function docPackages(): string[] {
  const f = merged()
  return [...new Set([...f.packages, ...(f.documentClass ? [f.documentClass] : [])])]
}

/** Never waits long: manuals are converted in the background and answer the next time. */
function quick<T>(p: Promise<T>, fallback: T, ms = 400): Promise<T> {
  return Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))])
}

function docKeysFor(target: string): Promise<DocKey[]> {
  if (/^\\(usepackage|documentclass)\//.test(target)) return Promise.resolve([])
  return quick(api.tex.docKeys(docPackages(), target), [])
}

function snippetEscape(s: string): string {
  return s.replace(/[\\$}]/g, '\\$&')
}

function keyItem(
  monaco: typeof Monaco,
  k: CwlKey,
  range: Monaco.IRange,
  i: number
): Monaco.languages.CompletionItem {
  const K = monaco.languages.CompletionItemKind
  const R = monaco.languages.CompletionItemInsertTextRule
  let insert = snippetEscape(k.name)
  let command: Monaco.languages.Command | undefined
  let detail = k.pkg
  if (!k.flag) {
    if (k.takesOptions || /\/\.(style|append style|prefix style)$/.test(k.name)) {
      insert += '={$1}'
      command = { id: 'editor.action.triggerSuggest', title: 'Suggest' }
      detail = `${k.pkg} · options`
    } else if (k.choices?.length || k.special) {
      insert += '='
      command = { id: 'editor.action.triggerSuggest', title: 'Suggest' }
      detail = `${k.pkg} · ${k.choices?.slice(0, 6).join(', ') ?? '%' + k.special}${(k.choices?.length ?? 0) > 6 ? ', …' : ''}`
    } else if (k.placeholder === '(…)') {
      insert += '=(${1})'
    } else if (k.placeholder) {
      insert += `=\${1:${snippetEscape(k.placeholder)}}`
      detail = `${k.pkg} · ${k.placeholder}`
    } else if (k.length) {
      insert += '=${1:1pt}'
      detail = `${k.pkg} · length`
    } else insert += '=$1'
  } else if (k.choices?.length) {
    detail = `${k.pkg} · [=${k.choices.join('|')}]`
  }
  const isStyle = k.pkg === 'project style'
  return {
    label: { label: k.name, description: isStyle ? 'your style' : k.pkg },
    kind: isStyle ? K.Color : k.flag ? K.EnumMember : K.Property,
    detail,
    insertText: insert,
    insertTextRules: R.InsertAsSnippet,
    range,
    command,
    sortText: (isStyle ? '0' : '1') + String(i).padStart(5, '0'),
    filterText: k.name
  }
}

let monacoRef: typeof Monaco | null = null
let completionProvider: Monaco.languages.CompletionItemProvider | null = null

/** Test/debug helper: suggestions at the "|" in `text` (file name decides .sty behaviour). */
export async function completeIn(text: string, name = 'test.tex'): Promise<{ label: string; insert: string }[]> {
  const m = monacoRef!
  const at = text.indexOf('|')
  const model = m.editor.createModel(text.slice(0, at) + text.slice(at + 1), 'latex', m.Uri.parse(`inmemory://completion/${Date.now()}/${name}`))
  try {
    const r = await completionProvider!.provideCompletionItems(model, model.getPositionAt(at), { triggerKind: 0 } as never, { isCancellationRequested: false } as never)
    return ((r as Monaco.languages.CompletionList | undefined)?.suggestions ?? []).map((s) => ({
      label: typeof s.label === 'string' ? s.label : s.label.label,
      insert: typeof s.insertText === 'string' ? s.insertText : ''
    }))
  } finally {
    model.dispose()
  }
}

function mkRange(model: Monaco.editor.ITextModel, startOffset: number, pos: Monaco.Position): Monaco.IRange {
  const s = model.getPositionAt(startOffset)
  return { startLineNumber: s.lineNumber, startColumn: s.column, endLineNumber: pos.lineNumber, endColumn: pos.column }
}

function simpleItems(
  monaco: typeof Monaco,
  values: string[],
  range: Monaco.IRange,
  kind: Monaco.languages.CompletionItemKind,
  detail?: string,
  suffix = ''
): Monaco.languages.CompletionItem[] {
  return values.map((v, i) => ({
    label: v,
    kind,
    detail,
    insertText: v + suffix,
    range,
    sortText: String(i).padStart(5, '0')
  }))
}

/**
 * The command argument the cursor is in: \cmd[..]{..}{| -> { cmd, index: 1 }.
 * `index` counts the {…} arguments only, as in a completion-file signature.
 */
function argAt(before: string): { cmd: string; index: number; typed: string } | null {
  const t = before.slice(-2000)
  let depth = 0
  for (let i = t.length - 1; i >= 0; i--) {
    const c = t[i]
    if (c === '}' && t[i - 1] !== '\\') depth++
    else if (c === '{' && t[i - 1] !== '\\') {
      if (depth) {
        depth--
        continue
      }
      // Count the brace groups between the command name and this one.
      let j = i - 1
      let groups = 0
      while (j >= 0) {
        while (j >= 0 && /\s/.test(t[j])) j--
        if (t[j] === '}' || t[j] === ']') {
          const open = t[j] === '}' ? '{' : '['
          const close = t[j]
          let d = 0
          for (; j >= 0; j--) {
            if (t[j] === close) d++
            else if (t[j] === open && --d === 0) break
          }
          if (open === '{') groups++
          j--
          continue
        }
        break
      }
      const m = /\\([A-Za-z]+)\*?$/.exec(t.slice(0, j + 1))
      return m ? { cmd: '\\' + m[1], index: groups, typed: t.slice(i + 1) } : null
    }
  }
  return null
}

/** What the completion files say about an argument: its raw name ("label", "imagefile", "name%specialDef") and the command's classification. */
function argInfo(cmd: string, index: number): { arg: string; flags: string } | null {
  for (const c of active.commands) {
    if (c.name !== cmd || c.args[index] === undefined) continue
    return { arg: c.args[index], flags: c.cls.split('/')[0].split('#')[0] }
  }
  return null
}

/** Kinds of arguments that only some commands are valid in ("%unit" for siunitx units), matched by the argument's name. */
function argKindAt(before: string): string | null {
  const at = argAt(before)
  const info = at && argInfo(at.cmd, at.index)
  if (!info) return null
  const kinds = new Set(active.commands.flatMap((c) => c.onlyIn ?? []).filter((k) => k.startsWith('%')).map((k) => k.slice(1)))
  const words = info.arg.replace(/%.*$/, '').split(/[^A-Za-z]+/)
  for (const k of kinds) if (words.some((w) => kindTier(w, normKind(k)) === 2)) return k
  return null
}

/**
 * Typed arguments: what an argument holds comes from the completion files of the
 * loaded packages, by classification (#r reference, #c/#C citation, #i include,
 * #g/#b graphics and bibliography files) and argument names (label, keylist,
 * imagefile, package, class, or any name of a kind such as "color").
 */
/**
 * Values of an argument by convention (placeholders.ts): "\cmd/<X>" keyval blocks name the
 * values of the first argument; a placeholder that starts the names of the TeX files next to
 * the defining package names a file family.
 */
async function conventionValues(cmd: string, index: number): Promise<string[]> {
  const out = index === 0 ? targetValues(cmd, active.keysByTarget.keys()) : []
  for (const c of commandsByName().get(cmd) ?? []) {
    const a = c.args[index]
    const stem = a === undefined ? '' : placeholderStem(a)
    if (stem.length >= 4) out.push(...familyValues(stem, await quick(packageFolder(c.pkg), NO_FOLDER, 800), available))
  }
  return [...new Set(out)]
}

async function argContext(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  pos: Monaco.Position,
  before: string
): Promise<Monaco.languages.CompletionItem[] | null> {
  const K = monaco.languages.CompletionItemKind
  const st = getState()
  const docDir = st.rootFile ? dirname(st.rootFile) : st.projectRoot
  const rng = (prefixLen: number): Monaco.IRange => ({
    startLineNumber: pos.lineNumber,
    startColumn: pos.column - prefixLen,
    endLineNumber: pos.lineNumber,
    endColumn: pos.column
  })
  const end = /\\end\{([^}]*)$/.exec(before)
  if (end) {
    const envs = openEnvs(model.getValue().slice(0, model.getOffsetAt(pos))).reverse()
    const close = model.getValueInRange({ startLineNumber: pos.lineNumber, startColumn: pos.column, endLineNumber: pos.lineNumber, endColumn: pos.column + 1 }) === '}'
    return simpleItems(monaco, [...new Set(envs)], rng(end[1].length), K.Struct, 'close environment', close ? '' : '}').map((it) => ({
      ...it,
      command: { id: ALIGN_END, title: 'Align with \\begin' }
    }))
  }
  const at = argAt(before)
  if (!at || at.typed.includes('\n')) return null
  const info = argInfo(at.cmd, at.index)
  if (!info) return null
  const typed = at.typed.slice(at.typed.lastIndexOf(',') + 1).trimStart()
  const r = rng(typed.length)
  const raw = info.arg
  const name = raw.replace(/%<|%>/g, '').replace(/%\w+/g, '').trim().toLowerCase()
  const f = info.flags
  // The argument names something new (a label, a colour, an environment): nothing to pick from.
  // A key=value argument ("options%keyvals", "%<options%>", or #1 of a source setter) belongs to the keyval engine below.
  if (/%keyvals\b/.test(raw) || /^(options|keys|key-?vals?|key-value|settings)$/.test(name) || (at.index === 0 && srcIndex()?.setters[at.cmd])) return null
  if (/%(labeldef|specialDef|envname|plain|text|title|definition|cmd)\b/.test(raw) || /d|N/.test(f) || /^(text|title|caption|content)$/.test(name)) return null
  const files = (test: (p: string) => boolean, strip: boolean): string[] =>
    listFiles(st.tree, (p) => test(p) && p !== model.uri.fsPath).map((p) => relative(docDir ?? '', p).replace(/\\/g, '/')).map((p) => (strip ? stripExt(p) : p))
  if (/r/.test(f) || /^label(list|s)?$/.test(name) || /%ref\b/.test(raw)) {
    return merged().labels.map((l, i) => ({ label: l.name, kind: K.Reference, insertText: l.name, range: r, detail: `line ${l.line}`, sortText: String(i).padStart(5, '0') }))
  }
  if (/c/i.test(f) || /^(keylist|bibid|bibkeys?|citekeys?)$/.test(name)) {
    return merged().bibEntries.map((e, i) => ({
      label: { label: e.key, description: [e.short, e.year].filter(Boolean).join(' ') || 'bibliography' },
      kind: K.Reference,
      insertText: e.key,
      range: r,
      detail: [e.short, e.year].filter(Boolean).join(', ') || undefined,
      documentation: e.title || undefined,
      sortText: String(i).padStart(5, '0')
    }))
  }
  if (/g/.test(f) || /imagefile/.test(name)) return simpleItems(monaco, files((p) => /\.(png|jpe?g|pdf|eps|svg|tif?f)$/i.test(p), false), r, K.File)
  if (/b/.test(f) || /^bib\s*files?$|bibliographic resource/.test(name)) return simpleItems(monaco, files((p) => extname(p) === '.bib', !/resource/.test(name)), r, K.File)
  if (/i/.test(f) || name === 'file') return simpleItems(monaco, files((p) => extname(p) === '.tex', true), r, K.File)
  if (name === 'package') return simpleItems(monaco, availablePackages(), r, K.Module, 'package')
  if (name === 'class') {
    const classes = [...available].filter((n) => n.startsWith('class-')).map((n) => n.slice(6))
    return simpleItems(monaco, [...new Set([...STANDARD_CLASSES, ...classes])], r, K.Class, 'class')
  }
  const conv = await conventionValues(at.cmd, at.index)
  const items = [...simpleItems(monaco, conv, r, K.EnumMember, raw), ...simpleItems(monaco, namesOf(name).filter((n) => !conv.includes(n)), r, K.Color, name)]
  items.forEach((it, i) => (it.sortText = String(i).padStart(5, '0')))
  return items.length ? items : null
}

function envItems(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  pos: Monaco.Position,
  prefix: string
): Monaco.languages.CompletionItem[] {
  const K = monaco.languages.CompletionItemKind
  const R = monaco.languages.CompletionItemInsertTextRule
  // Replace "\begin{prefix" plus an auto-closed "}" if present.
  const startCol = pos.column - prefix.length - '\\begin{'.length
  const nextChar = model.getValueInRange({ startLineNumber: pos.lineNumber, startColumn: pos.column, endLineNumber: pos.lineNumber, endColumn: pos.column + 1 })
  const range = { startLineNumber: pos.lineNumber, startColumn: startCol, endLineNumber: pos.lineNumber, endColumn: pos.column + (nextChar === '}' ? 1 : 0) }
  const seen = new Set<string>()
  const items: Monaco.languages.CompletionItem[] = []
  const add = (env: string, snippet: string, sig: string, pkg: string, unusual: boolean): void => {
    const k = env + '|' + sig
    if (seen.has(k)) return
    seen.add(k)
    items.push({
      label: { label: env, detail: sig.replace(/^\\begin\{[^}]+\}/, ''), description: pkg },
      kind: K.Struct,
      // Monaco indents a snippet's later lines to the current line itself; adding it here doubled it.
      insertText: snippet,
      insertTextRules: R.InsertAsSnippet,
      range,
      filterText: '\\begin{' + env,
      sortText: (unusual ? '2' : '1') + env
    })
  }
  for (const e of active.envs) add(e.env!, e.snippet, e.signature, e.pkg, e.unusual)
  for (const e of projectEnvs()) add(e, `\\\\begin{${e}}\n\t$0\n\\\\end{${e}}`, `\\begin{${e}}`, 'project', false)
  return items
}

function commandItems(
  monaco: typeof Monaco,
  pos: Monaco.Position,
  prefix: string,
  envStack: string[],
  opts: { argKind?: string | null; atLetter?: boolean } = {}
): Monaco.languages.CompletionItem[] {
  const K = monaco.languages.CompletionItemKind
  const R = monaco.languages.CompletionItemInsertTextRule
  const range = { startLineNumber: pos.lineNumber, startColumn: pos.column - prefix.length - 1, endLineNumber: pos.lineNumber, endColumn: pos.column }
  const seen = new Set<string>()
  const items: Monaco.languages.CompletionItem[] = []
  const envSet = new Set(envStack)
  const argKind = opts.argKind ? '%' + opts.argKind : null
  // Inside an argument of a special kind (e.g. the unit of \si{...}): only commands made for it.
  if (argKind && active.commands.some((c) => c.onlyIn?.includes(argKind))) {
    for (const c of active.commands) {
      if (!c.onlyIn?.includes(argKind) || seen.has(c.signature)) continue
      seen.add(c.signature)
      items.push({
        label: { label: c.signature, description: c.pkg },
        kind: K.Unit,
        insertText: c.snippet,
        insertTextRules: R.InsertAsSnippet,
        range,
        filterText: c.name,
        sortText: (c.unusual ? '2' : '1') + c.name
      })
    }
    return items
  }
  if (!prefix) {
    for (const sc of SYMBOL_COMMANDS) {
      items.push({
        label: { label: sc.name, description: sc.detail },
        kind: K.Keyword,
        insertText: sc.snippet ?? snippetEscape(sc.name),
        insertTextRules: R.InsertAsSnippet,
        range,
        filterText: sc.name,
        sortText: '6' + sc.name
      })
    }
  }
  if (opts.atLetter) {
    for (const name of internalCommands()) {
      if (seen.has(name)) continue
      seen.add(name)
      items.push({
        label: { label: name, description: 'internal (@)' },
        kind: K.Variable,
        insertText: snippetEscape(name),
        insertTextRules: R.InsertAsSnippet,
        range,
        filterText: name,
        sortText: (name.includes('@') && prefix.includes('@') ? '0' : '5') + name
      })
    }
  }
  for (const c of active.commands) {
    if (c.onlyIn && !c.onlyIn.some((e) => envSet.has(e))) continue
    if (seen.has(c.signature)) continue
    seen.add(c.signature)
    const inEnvBoost = c.onlyIn ? '0' : ''
    items.push({
      label: { label: c.signature, description: c.pkg },
      kind: c.math ? K.Operator : K.Function,
      insertText: c.snippet,
      insertTextRules: R.InsertAsSnippet,
      range,
      filterText: c.name,
      sortText: inEnvBoost + (c.unusual ? '3' : c.pkg === 'latex-dev' ? '2' : '1') + c.name + String(c.signature.length).padStart(3, '0')
    })
  }
  // \begin{...} as a command too, so "\beg" lists environments.
  for (const c of active.envs) {
    if (c.unusual) continue
    const sig = c.signature
    if (seen.has(sig)) continue
    seen.add(sig)
    items.push({
      label: { label: sig, description: c.pkg },
      kind: K.Struct,
      insertText: c.snippet,
      insertTextRules: R.InsertAsSnippet,
      range,
      filterText: '\\begin' + c.env,
      sortText: '4' + c.env
    })
  }
  // Public commands found in the installed package sources but missing from the completion files.
  const known = new Set(active.commands.map((c) => c.name))
  for (const [name, sig] of Object.entries(srcCommands())) {
    if (known.has(name) || seen.has(name)) continue
    seen.add(name)
    items.push({
      label: { label: name + sig, description: 'package source' },
      kind: K.Function,
      insertText: toSnippet(name + sig).snippet,
      insertTextRules: R.InsertAsSnippet,
      range,
      filterText: name,
      sortText: '5' + name
    })
  }
  // Macros the project makes with command definers of the completion files (#d: \DeclareMathOperator{\Tr}).
  const definers = new Set(active.commands.filter((c) => /d/.test(c.cls.split('/')[0].split('#')[0])).map((c) => c.name.slice(1)))
  const made = merged().cmdCalls.filter(([c]) => definers.has(c)).map(([, name, args]) => ({ name, args }))
  for (const u of [...merged().commands, ...made]) {
    if (seen.has(u.name)) continue
    seen.add(u.name)
    let snip = snippetEscape(u.name)
    for (let i = 1; i <= u.args; i++) snip += `{\${${i}}}`
    items.push({
      label: { label: u.name + '{}'.repeat(u.args), description: 'your macro' },
      kind: K.Variable,
      insertText: snip,
      insertTextRules: R.InsertAsSnippet,
      range,
      filterText: u.name,
      sortText: '0' + u.name
    })
  }
  return items
}

const ALIGN_END = 'kallos.alignEnd'

/** After an "\end{env}" completion: line it up with its \begin (inserted text is not re-indented the way typed text is). */
function alignEnd(monaco: typeof Monaco): void {
  const ed = monaco.editor.getEditors().find((e) => e.hasTextFocus())
  const model = ed?.getModel()
  const pos = ed?.getPosition()
  if (!ed || !model || !pos) return
  const m = /^([ \t]*)\\end\{([^}]+)\}/.exec(model.getLineContent(pos.lineNumber))
  if (!m) return
  const want = beginIndent(model.getValueInRange({ startLineNumber: 1, startColumn: 1, endLineNumber: pos.lineNumber, endColumn: 1 }), m[2])
  if (want === null || want === m[1]) return
  ed.executeEdits('align-end', [{ range: new monaco.Range(pos.lineNumber, 1, pos.lineNumber, m[1].length + 1), text: want }])
}

export function registerLatexProviders(monaco: typeof Monaco): void {
  monacoRef = monaco
  monaco.editor.registerCommand(ALIGN_END, () => alignEnd(monaco))
  completionProvider = {
    // No "," or " ": after finishing an option the list must not pop up again (Enter = new line).
    triggerCharacters: ['\\', '{', '[', '=', '/', '(', '.'],
    async provideCompletionItems(model, pos) {
      await refreshActivePackages()
      await srcReady()
      const offset = model.getOffsetAt(pos)
      const windowStart = Math.max(0, offset - 20000)
      const full = model.getValue()
      const before = full.slice(windowStart, offset)
      const after = full.slice(offset, offset + 400)
      const lineBefore = model.getLineContent(pos.lineNumber).slice(0, pos.column - 1)
      if (/(^|[^\\])%/.test(lineBefore.replace(/\\\\/g, ''))) return { suggestions: [] }

      const K0 = monaco.languages.CompletionItemKind
      const R0 = monaco.languages.CompletionItemInsertTextRule
      // 0) Symbol commands: "\\", "\[", "\{" ... (the second character is the whole name)
      const sym = /(^|[^\\])(\\[^a-zA-Z@\s])$/.exec(lineBefore) ?? (/^\\\\$|[^\\]\\\\$/.test(lineBefore) ? ['', '', '\\\\'] : null)
      if (sym) {
        const typed = sym[2]
        const range = { startLineNumber: pos.lineNumber, startColumn: pos.column - typed.length, endLineNumber: pos.lineNumber, endColumn: pos.column }
        const hits = SYMBOL_COMMANDS.filter((c) => c.name.startsWith(typed))
        if (hits.length) {
          return {
            suggestions: hits.map((c, i) => ({
              label: { label: c.name, description: c.detail },
              kind: K0.Keyword,
              insertText: c.snippet ?? snippetEscape(c.name),
              insertTextRules: R0.InsertAsSnippet,
              range,
              filterText: c.name,
              sortText: String(i).padStart(3, '0')
            }))
          }
        }
      }
      // 1) Command being typed
      const cm = /\\([a-zA-Z@]*)$/.exec(lineBefore)
      if (cm && !/\\begin\{[^}]*$/.test(lineBefore)) {
        const envStack = openEnvs(full.slice(Math.max(0, offset - 60000), offset))
        const atLetter = /\.(sty|cls|dtx)$/i.test(model.uri.path) || full.lastIndexOf('\\makeatletter', offset) > full.lastIndexOf('\\makeatother', offset)
        return { suggestions: commandItems(monaco, pos, cm[1], envStack, { argKind: argKindAt(before), atLetter }) }
      }
      // 2) \begin{env
      const bm = /\\begin\{([^}]*)$/.exec(lineBefore)
      if (bm) return { suggestions: envItems(monaco, model, pos, bm[1]) }
      // 3) Typed arguments (labels, citations, files, packages, named things)
      const arg = await argContext(monaco, model, pos, lineBefore)
      if (arg) return { suggestions: arg }
      // 3b) Options written with punctuation: "-{Name", "-{Name[keys"
      const pu = punctContext(before)
      if (pu) {
        const range = mkRange(model, windowStart + pu.start, pos)
        if (pu.kind === 'name') return { suggestions: simpleItems(monaco, punctNames(), range, K0.EnumMember) }
        return { suggestions: keysForNamed(pu.name).map((k, i) => keyItem(monaco, k, range, i)) }
      }
      // 3c) Parentheses in a statement or a key value: "(a.no", "(ax"
      const pa = parenContext(before)
      if (pa) {
        const range = mkRange(model, windowStart + pa.start, pos)
        if (pa.afterDot) return { suggestions: simpleItems(monaco, dotNames(), range, K0.EnumMember) }
        return {
          suggestions: parenItems().map((p, i) => ({
            label: p.label,
            kind: p.kind === 'node' ? K0.Reference : K0.Module,
            insertText: p.insert,
            range,
            sortText: (p.kind === 'node' ? '0' : '1') + String(i).padStart(5, '0')
          }))
        }
      }
      // 4) key=value lists, including nested styles
      const kv = keyvalContext(before, after)
      if (kv) {
        const range = mkRange(model, windowStart + kv.prefixStart, pos)
        const K = monaco.languages.CompletionItemKind
        // A full key path: "/pgf/number format/" lists what is inside, like folders.
        if (kv.mode === 'key' && kv.prefix.startsWith('/')) {
          return {
            suggestions: pathItems(kv.prefix).map((p, i) =>
              p.folder
                ? { label: p.label, kind: K.Folder, insertText: p.label, range, filterText: p.label, sortText: '0' + String(i).padStart(5, '0'), command: { id: 'editor.action.triggerSuggest', title: 'Suggest' } }
                : keyItem(monaco, p.key!, range, i)
            )
          }
        }
        // "-Ste": an option led by punctuation, without braces.
        const pi = kv.mode === 'key' ? punctItem(kv.prefix) : null
        if (pi !== null) return { suggestions: simpleItems(monaco, punctNames(), mkRange(model, windowStart + kv.prefixStart + pi, pos), K.EnumMember) }
        const res = resolveKeyCtx(kv)
        // Keys seen in the manuals' examples of this target: after the known ones, or alone when none are known.
        const docs = kv.chain.length ? [] : await docKeysFor(kv.alt && !hasOptions(kv.target) ? kv.alt : kv.target)
        if (res.kind === 'keys' || (kv.mode === 'key' && docs.length)) {
          const known = res.kind === 'keys' ? res.keys : []
          const extra = docs.filter((d) => !findKey(known, d.key))
          return {
            suggestions: [
              ...known.map((k, i) => keyItem(monaco, k, range, i)),
              ...extra.map((d, i) => ({
                ...keyItem(monaco, { name: d.key, flag: !d.values.length, choices: d.values.length > 1 ? d.values : undefined, placeholder: d.values.length === 1 ? d.values[0] : undefined, pkg: d.pkg + ' manual' }, range, i),
                sortText: '3' + String(i).padStart(5, '0'),
                documentation: { value: '```latex\n' + d.example + '\n```' }
              }))
            ]
          }
        }
        if (res.kind === 'values') {
          let vals = valuesFor(res.key, res.keyName)
          if (!vals.length) vals = docs.find((d) => d.key === stripPath(res.keyName))?.values ?? []
          const k = stripPath(res.keyName)
          // "K=" defines a new K when a sibling key "K name" exists: picking an existing one means "K name=V".
          const sib = vals.length ? resolveKeyCtx({ ...kv, mode: 'key', key: undefined }) : null
          if (sib?.kind === 'keys' && findKey(sib.keys, `${k} name`)) {
            const keyRange = mkRange(model, windowStart + kv.keyStart, pos)
            return { suggestions: vals.map((v, i) => ({ label: v, kind: K.Value, detail: `${k} name=${v}`, insertText: `${k} name=${v}`, filterText: kv.key + '=' + v, range: keyRange, sortText: String(i).padStart(5, '0') })) }
          }
          return { suggestions: simpleItems(monaco, vals, range, K.Value, res.key ? `${res.key.pkg} · ${k}` : undefined) }
        }
        if (res.kind === 'none') return { suggestions: [] }
      }
      // 5) Words of a statement's grammar: "\draw (0,0) ci" -> circle, learned from the package.
      const sw = statementWordContext(before)
      if (sw) {
        const range = mkRange(model, windowStart + sw.start, pos)
        return {
          suggestions: statementWords(sw.cmd).map((o, i) => ({
            label: o.word,
            kind: K0.Keyword,
            insertText: o.snippet,
            insertTextRules: R0.InsertAsSnippet,
            range,
            sortText: String(i).padStart(4, '0')
          }))
        }
      }
      return { suggestions: [] }
    }
  }
  monaco.languages.registerCompletionItemProvider('latex', completionProvider)

  monaco.languages.registerHoverProvider('latex', {
    async provideHover(model, pos) {
      await refreshActivePackages()
      const offset = model.getOffsetAt(pos)
      const full = model.getValue()
      const line = model.getLineContent(pos.lineNumber)
      // Hover over a command: show signatures.
      const word = model.getWordAtPosition(pos)
      if (word && line[word.startColumn - 2] === '\\' || word?.word.startsWith('\\')) {
        const name = word!.word.startsWith('\\') ? word!.word : '\\' + word!.word
        const sigs = active.commands.filter((c) => c.name === name).slice(0, 6)
        const srcSig = srcCommands()[name]
        const contents: Monaco.IMarkdownString[] = []
        if (sigs.length) contents.push({ value: '```latex\n' + sigs.map((s) => s.signature).join('\n') + '\n```' }, { value: `package: \`${sigs[0].pkg}\`` })
        else if (srcSig !== undefined) contents.push({ value: '```latex\n' + name + srcSig + '\n```' }, { value: 'package source' })
        // The manual passage that best matches the command (keyword index of the installed manuals).
        const doc = (await quick(api.tex.docSearch(docPackages(), name, 1), []))[0]
        if (doc) contents.push({ value: `*${doc.pkg} manual, p. ${doc.page}*\n\n\`\`\`text\n${doc.text.slice(0, 700)}\n\`\`\`` })
        if (contents.length) return { contents }
      }
      // Hover over a key inside an option list.
      const lineStart = model.getOffsetAt({ lineNumber: pos.lineNumber, column: 1 })
      const rel = offset - lineStart
      const lm = /[^,[{=]*$/.exec(line.slice(0, rel))
      const rm = /^[^,\]}=]*/.exec(line.slice(rel))
      const keyText = ((lm?.[0] ?? '') + (rm?.[0] ?? '')).trim()
      if (!keyText) return null
      const startOff = offset - (lm?.[0].length ?? 0)
      const kv = keyvalContext(full.slice(Math.max(0, startOff - 20000), startOff), full.slice(startOff, startOff + 400))
      if (!kv || kv.mode !== 'key') return null
      const res = resolveKeyCtx(kv)
      if (res.kind !== 'keys') return null
      const def = findKey(res.keys, keyText)
      if (!def) return null
      const lines = [`**${def.name}** — \`${def.pkg}\` key for \`${kv.alt && !hasOptions(kv.target) ? kv.alt : kv.target}\`${kv.chain.length ? ' › ' + kv.chain.join(' › ') : ''}`]
      if (def.choices?.length) lines.push(`values: ${def.choices.map((c) => '`' + c + '`').join(', ')}`)
      if (def.placeholder) lines.push(`value: ${def.placeholder}`)
      if (def.takesOptions) lines.push('value: a list of options')
      return { contents: lines.map((value) => ({ value })) }
    }
  })
}

/** Debug helper for tests and the agent: what would be suggested here? */
export async function suggestAt(text: string): Promise<{ target?: string; chain?: string[]; keys: string[] }> {
  await refreshActivePackages()
  const kv = keyvalContext(text, '')
  if (!kv) return { keys: [] }
  const r = resolveKeyCtx(kv)
  return {
    target: kv.target,
    chain: kv.chain,
    keys: r.kind === 'keys' ? r.keys.map((k) => k.name) : r.kind === 'values' ? valuesFor(r.key, r.keyName) : []
  }
}
