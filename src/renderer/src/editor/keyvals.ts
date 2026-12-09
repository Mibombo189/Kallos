// Context engine for key=value option lists.
//
// TeXstudio maps a keyval list to the command that owns it (\begin{axis}[...]).
// Kallos also walks *nested* groups, so it knows that the cursor in
//
//   \pgfplotsset{every axis plot/.style={very thick, mark=|}}
//   \begin{axis}[legend style={at={(0.5,-0.1)}, anch|}]
//   \tikzset{wire/.style={draw, line w|}}
//
// is in a pgfplots style, a TikZ style and a TikZ style respectively, and
// suggests the right keys (plus styles the user defined in the project).

import { isEscaped, maskCommentsLight } from './text'

export type Owner =
  | { kind: 'key'; key: string; groups?: number }
  | { kind: 'command'; cmd: string; env?: string; groups: number }
  /** A bare word before the options: node[...] or edge[...] inside a statement. */
  | { kind: 'word'; word: string }
  | { kind: 'unknown' }

export interface Frame {
  open: '{' | '[' | '('
  pos: number
  owner: Owner
}

export interface KeyvalContext {
  /** e.g. "\\begin{axis}", "\\pgfplotsset", "\\draw", "\\usepackage/circuitikz" */
  target: string
  /**
   * Used when `target` has no options of its own: for a bare word's options (node[...]) the
   * statement command; for "\cmd[...]{value}" (target "\cmd/value") the command itself.
   */
  alt?: string
  /** Keys whose braced values enclose the cursor, outermost first. */
  chain: string[]
  /** Per chain key: how many {...} groups of its value precede the cursor's group (colormap={name}{|}). */
  chainGroups: number[]
  mode: 'key' | 'value'
  /** Key whose value is being typed (value mode). */
  key?: string
  /** Text typed so far for the current key or value. */
  prefix: string
  /** Offset (in the window) where the replaceable prefix starts. */
  prefixStart: number
  /** Offset (in the window) where the current key starts. */
  keyStart: number
}

const CLOSE: Record<string, string> = { '{': '}', '[': ']', '(': ')' }
const OPEN_OF: Record<string, string> = { '}': '{', ']': '[', ')': '(' }

function skipWsBack(t: string, j: number): number {
  while (j >= 0 && /\s/.test(t[j])) j--
  return j
}

/** Index of the opener matching the closer at j (scanning backwards), or -1. */
function matchBack(t: string, j: number): number {
  const close = t[j]
  const open = OPEN_OF[close]
  let depth = 0
  for (let i = j; i >= 0; i--) {
    const c = t[i]
    if (isEscaped(t, i)) continue
    if (c === close) depth++
    else if (c === open) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function ownerOf(t: string, pos: number): Owner {
  let j = skipWsBack(t, pos - 1)
  if (j < 0) return { kind: 'unknown' }
  if (t[j] === '=') {
    // key={...}: read the key backwards up to , [ { at depth 0
    let i = j - 1
    while (i >= 0) {
      const c = t[i]
      if ((c === '}' || c === ']' || c === ')') && !isEscaped(t, i)) {
        const m = matchBack(t, i)
        if (m < 0) break
        i = m - 1
        continue
      }
      if ((c === ',' || c === '[' || c === '{') && !isEscaped(t, i)) break
      i--
    }
    const k = t.slice(i + 1, j).trim()
    return k ? { kind: 'key', key: k } : { kind: 'unknown' }
  }
  let groups = 0
  let firstBrace: string | undefined
  while (j >= 0 && (t[j] === '}' || t[j] === ']' || t[j] === ')') && !isEscaped(t, j)) {
    const m = matchBack(t, j)
    if (m < 0) return { kind: 'unknown' }
    if (t[j] === '}') firstBrace = t.slice(m + 1, j)
    groups++
    j = skipWsBack(t, m - 1)
  }
  if (groups > 0 && j >= 0 && t[j] === '=') {
    const inner = ownerOf(t, j + 1)
    if (inner.kind === 'key') return { kind: 'key', key: inner.key, groups }
  }
  if (j >= 0 && t[j] === '+') j-- // \addplot+[...]
  // Command, or a bare word inside a statement (node[...])
  let k = j
  while (k >= 0 && /[A-Za-z@*0-9]/.test(t[k])) k--
  const word = t.slice(k + 1, j + 1)
  if (!word) return { kind: 'unknown' }
  if (k >= 0 && t[k] === '\\') {
    let cmd = '\\' + word
    if (t[j + 1] === '+') cmd += '+'
    else if (t.slice(j + 1, j + 2) === '+') cmd += '+'
    return { kind: 'command', cmd, env: cmd === '\\begin' ? firstBrace : undefined, groups }
  }
  if (/^[a-z]+$/.test(word)) return { kind: 'word', word }
  return { kind: 'unknown' }
}

/** Enclosing unmatched groups, innermost first. */
export function enclosingFrames(t: string, maxFrames = 8): Frame[] {
  const frames: Frame[] = []
  const pending: string[] = []
  for (let i = t.length - 1; i >= 0 && frames.length < maxFrames; i--) {
    const c = t[i]
    if (c !== '{' && c !== '}' && c !== '[' && c !== ']' && c !== '(' && c !== ')') continue
    if (isEscaped(t, i)) continue
    if (c === '}' || c === ']' || c === ')') {
      pending.push(c)
      continue
    }
    const want = CLOSE[c]
    if (pending.length) {
      if (pending[pending.length - 1] === want) {
        pending.pop()
        continue
      }
      if (c !== '{') continue // stray [ or ( in text: TeX does not balance them
      while (pending.length && pending[pending.length - 1] !== '}') pending.pop()
      if (pending.length) {
        pending.pop()
        continue
      }
    }
    const owner = ownerOf(t, i)
    frames.push({ open: c as Frame['open'], pos: i, owner })
    if (owner.kind === 'command' || owner.kind === 'unknown') break
  }
  return frames
}

/**
 * Work out the keyval context at the end of `before`.
 * `after` is the text following the cursor (used for \usepackage[..]{pkg}).
 */
export function keyvalContext(beforeRaw: string, after: string): KeyvalContext | null {
  const before = maskCommentsLight(beforeRaw)
  const frames = enclosingFrames(before)
  if (!frames.length) return null
  const cur = frames[0]
  if (cur.open === '(') return null
  const baseIdx = frames.findIndex((f) => f.owner.kind === 'command' || f.owner.kind === 'word')
  if (baseIdx < 0) return null
  const base = frames[baseIdx]
  // Every frame between the cursor and the base must be a key={...} value.
  const chain: string[] = []
  const chainGroups: number[] = []
  for (let i = baseIdx - 1; i >= 0; i--) {
    const o = frames[i].owner
    if (o.kind !== 'key') return null
    chain.push(o.key)
    chainGroups.push(o.groups ?? 0)
  }
  let target: string
  let alt: string | undefined
  const o = base.owner
  if (o.kind === 'word') {
    if (base.open !== '[') return null
    // node[...] takes the options of \node when that command has options, else those
    // of the statement it is in (\draw ... edge[...]); the caller decides with `alt`.
    target = '\\' + o.word
    const head = before.slice(0, base.pos)
    const stmt = /\\([A-Za-z]+)/.exec(head.slice(head.lastIndexOf(';') + 1))
    if (stmt) alt = '\\' + stmt[1]
  } else if (o.kind === 'command') {
    // The {value} after the options: \usepackage[..]{pkg}, \usetheme[..]{Madrid}, \begin{otherlanguage}[..]{greek}.
    const value = base.open === '[' ? /^[^\]]*\]\s*\{([^}]+)\}/.exec(after)?.[1].split(',')[0].trim() : undefined
    if (o.cmd === '\\begin') {
      if (!o.env || base.open !== '[') return null
      target = `\\begin{${o.env}}`
    } else if ((o.cmd === '\\usepackage' || o.cmd === '\\documentclass' || o.cmd === '\\RequirePackage') && base.open === '[') {
      if (!value) return null
      target = `${o.cmd === '\\RequirePackage' ? '\\usepackage' : o.cmd}/${value}`
    } else target = o.cmd
    // Options of that value ("#keyvals:\usetheme/Madrid") when there are any, else those of
    // the command or environment (resolveKeyCtx falls back to `alt`).
    if (value && !target.includes('/')) {
      alt = target
      target = `${target}/${value}`
    }
  } else return null

  // Position inside the innermost group: key or value?
  const seg = before.slice(cur.pos + 1)
  let depth = 0
  let lastComma = -1
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]
    if (isEscaped(seg, i)) continue
    if (c === '{' || c === '[' || c === '(') depth++
    else if (c === '}' || c === ']' || c === ')') depth--
    else if (c === ',' && depth === 0) lastComma = i
    // Lists without commas: "a=(1,2) b=(3,4)" or "color(0cm)=(blue); color(1cm)=(red)".
    else if (depth === 0 && (c === ';' || (/\s/.test(c) && /[)}\]]/.test(seg[i - 1] ?? '') && seg.slice(lastComma + 1, i).includes('=')))) lastComma = i
  }
  const item = seg.slice(lastComma + 1)
  const eq = item.indexOf('=')
  const itemStart = cur.pos + 1 + lastComma + 1
  if (eq >= 0) {
    const key = item.slice(0, eq).trim()
    const valRaw = item.slice(eq + 1)
    const lead = valRaw.length - valRaw.trimStart().length
    return {
      target,
      alt,
      chain,
      chainGroups,
      mode: 'value',
      key,
      prefix: valRaw.trimStart(),
      prefixStart: itemStart + eq + 1 + lead,
      keyStart: itemStart + (item.length - item.trimStart().length)
    }
  }
  const lead = item.length - item.trimStart().length
  return { target, alt, chain, chainGroups, mode: 'key', prefix: item.trimStart(), prefixStart: itemStart + lead, keyStart: itemStart + lead }
}

export const STYLE_HANDLER = /\/\.(style|append style|prefix style|style \d+ args|style n args|style args|estyle|search also|default)\s*$/
export const CODE_HANDLER = /\/\.(code|code \d+ args|code n args|initial|value required|value forbidden|is if|is choice|list|get|store in)\s*$/
