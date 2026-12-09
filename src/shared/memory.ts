// AI memory: a journal of build errors and the edits that verifiably fixed them,
// plus helpers for the per-project notes file. Pure functions (no IPC, no DOM),
// so the renderer, the main process and the tests share them.

import { errorSpot } from './logParser'

export interface FixEntry {
  id: string
  createdAt: number
  errorMessage: string
  normalizedError: string
  /** The specific name the error is about (control sequence, file, environment), kept apart from the key. */
  command: string | null
  /** Package or class that reported the error, when known. */
  source: string | null
  errorContext: string
  /** Project-relative file the fix changed. */
  file: string
  before: string
  after: string
  fixedBy: 'ai' | 'user'
  engine: string
  packages: string[]
  uses: number
  lastUsed: number
}

/** A build error waiting for a later build to prove it fixed. */
export interface PendingError {
  message: string
  key: string
  command: string | null
  source: string | null
  /** Project-relative file, or '' when TeX did not say. */
  file: string
  line: number | null
  context: string
}

export const JOURNAL_CAP = 500
/** Longest before/after snippet (changed lines) worth remembering. */
export const SNIPPET_LINES = 40
const LOCAL_FIXES = 600
const LOCAL_NOTES = 800
export const API_BUDGET = { fixes: 1500, notes: 2000 }

/** Character budgets for <past_fixes> and <project_notes>: small local models get less. */
export function memoryBudget(local: boolean): { fixes: number; notes: number } {
  return local ? { fixes: LOCAL_FIXES, notes: LOCAL_NOTES } : API_BUDGET
}

// ---------------------------------------------------------------- normalization

const CS = /\\(?:[A-Za-z@]+\*?|.)/
const QUOTED = /`([^'`\n]*)'|"([^"\n]*)"/
const PATH = /(?:[A-Za-z]:)?(?:[\w.~-]*[\\/])+[\w.-]+|\b[\w-]+\.(?:tex|sty|cls|bib|bbl|aux|def|cfg|fd|clo|ldf|lua|tikz|png|jpe?g|pdf|eps|svg)\b/gi

/**
 * Key that matches the same error at another line, in another file or about
 * another name: lower-case, with names, paths and numbers replaced. The name
 * (a control sequence in the message or where TeX stopped, else a quoted
 * name) is returned separately.
 */
export function normalizeError(message: string, context?: string): { key: string; command: string | null } {
  const msg = message.replace(/^!\s*/, '').trim()
  const tok = errorSpot(context)?.token ?? ''
  const q = QUOTED.exec(msg)
  const command = CS.exec(msg)?.[0] ?? CS.exec(tok)?.[0] ?? ((q?.[1] ?? q?.[2] ?? '').replace(/\\/g, '/') || null)
  const key = msg
    .replace(/\\(?:[A-Za-z@]+\*?|.)/g, '\\cs')
    .replace(/`[^'`\n]*'|"[^"\n]*"/g, "''")
    .replace(/\{[^{}]*\}/g, '{}')
    .replace(PATH, '<file>')
    .replace(/\d+(?:\.\d+)?/g, '#')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.]+$/, '')
  return { key, command }
}

// TeX log vocabulary that every message shares; it says nothing about which error it is.
const STOP = new Set(['latex', 'error', 'package', 'class', 'warning', 'the', 'on', 'input', 'line', 'in', 'of', 'a', 'an', 'is', 'cs', 'file'])

function tokens(key: string): Set<string> {
  return new Set(key.split(/[^a-z]+/).filter((t) => t.length > 1 && !STOP.has(t)))
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let n = 0
  for (const t of a) if (b.has(t)) n++
  return n / (a.size + b.size - n)
}

const MIN_SCORE = 20

/** How well a journal entry fits an error: exact key > same name or package > shared words. 0 = unrelated. */
export function scoreMatch(e: FixEntry, q: Pick<PendingError, 'key' | 'command' | 'source'>): number {
  let s = 0
  if (e.normalizedError === q.key) s += 100
  if (q.command && e.command === q.command) s += 50
  if (q.source && e.source === q.source) s += 20
  s += 40 * jaccard(tokens(e.normalizedError), tokens(q.key))
  return s >= MIN_SCORE ? s : 0
}

/** Best journal entries for one error, most relevant first. */
export function findFixes(journal: FixEntry[], q: Pick<PendingError, 'key' | 'command' | 'source'>, limit = 2): FixEntry[] {
  return journal
    .map((e) => ({ e, s: scoreMatch(e, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || b.e.uses - a.e.uses || (b.e.lastUsed || b.e.createdAt) - (a.e.lastUsed || a.e.createdAt))
    .slice(0, limit)
    .map((x) => x.e)
}

// ---------------------------------------------------------------- diff

export interface Hunk {
  /** Changed lines in the old text: [start, end), 0-based. */
  start: number
  end: number
  /** Changed lines in the new text. */
  newStart: number
  newEnd: number
  /** Old and new text of the change with one unchanged line around it. */
  before: string
  after: string
}

/**
 * Line hunks between two texts. Hunks with more than maxLines changed lines on
 * either side are left out (too big to be a reusable fix).
 */
export function diffHunks(a: string, b: string, maxLines = SNIPPET_LINES): Hunk[] {
  if (a === b) return []
  const A = a.split('\n')
  const B = b.split('\n')
  let p = 0
  while (p < A.length && p < B.length && A[p] === B[p]) p++
  let s = 0
  while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++
  const am = A.slice(p, A.length - s)
  const bm = B.slice(p, B.length - s)
  // Edit script over the middle: LCS when small enough, else one block.
  const ops: ('=' | '-' | '+')[] = []
  if (am.length * bm.length <= 250_000) {
    const n = am.length
    const m = bm.length
    const L: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = am[i] === bm[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) (ops.push('='), i++, j++)
      else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) (ops.push('+'), j++)
      else (ops.push('-'), i++)
    }
  } else {
    ops.push(...am.map(() => '-' as const), ...bm.map(() => '+' as const))
  }
  const hunks: Hunk[] = []
  let i = p
  let j = p
  let k = 0
  while (k < ops.length) {
    if (ops[k] === '=') {
      i++, j++, k++
      continue
    }
    const hs = { i, j }
    // A hunk runs on through gaps of up to 2 unchanged lines.
    let end = k
    let ci = i
    let cj = j
    let ei = i
    let ej = j
    while (end < ops.length) {
      if (ops[end] === '=') {
        let g = end
        while (g < ops.length && ops[g] === '=') g++
        if (g === ops.length || g - end > 2) break
        ci += g - end
        cj += g - end
        end = g
        continue
      }
      if (ops[end] === '-') ci++
      else cj++
      end++
      ei = ci
      ej = cj
    }
    k = end
    i = ci
    j = cj
    if (ei - hs.i > maxLines || ej - hs.j > maxLines) continue
    const c0 = Math.max(0, hs.i - 1)
    const d0 = Math.max(0, hs.j - 1)
    hunks.push({
      start: hs.i,
      end: ei,
      newStart: hs.j,
      newEnd: ej,
      before: A.slice(c0, Math.min(A.length, ei + 1)).join('\n'),
      after: B.slice(d0, Math.min(B.length, ej + 1)).join('\n')
    })
  }
  return hunks
}

// ---------------------------------------------------------------- recording

export interface CompileFacts {
  /** Errors of the earlier build that failed. */
  pending: PendingError[]
  /** Errors of this build. */
  errors: PendingError[]
  /** True when TeX stopped early, so a missing error proves nothing. */
  fatal: boolean
  /** File texts (project-relative path -> text) when the earlier build ran, and now. */
  before: Record<string, string>
  now: Record<string, string>
  /** Files the AI edited in between. */
  aiTouched: Set<string>
  engine: string
  packages: string[]
  time: number
  newId: () => string
}

const groupKey = (e: Pick<PendingError, 'key' | 'file'>): string => `${e.key}\u0000${e.file}`

/**
 * Journal entries for the errors of the earlier build that this build no
 * longer has, each paired with the edit nearest to it. Nothing is recorded
 * when TeX stopped early, when nothing changed (including edits undone before
 * the build), when the change is too big, or when the edited spot now has an error.
 */
export function fixesFromCompile(f: CompileFacts): FixEntry[] {
  if (f.fatal || !f.pending.length) return []
  const remaining = new Map<string, number>()
  for (const e of f.errors) remaining.set(groupKey(e), (remaining.get(groupKey(e)) ?? 0) + 1)
  const hunks: (Hunk & { file: string })[] = []
  for (const [file, old] of Object.entries(f.before)) {
    const cur = f.now[file]
    if (cur === undefined || cur === old) continue
    // A spot that has an error now is not fixed, only changed.
    const broken = f.errors.filter((e) => e.file === file && e.line !== null).map((e) => e.line! - 1)
    for (const h of diffHunks(old, cur)) {
      if (!broken.some((l) => l >= h.newStart - 1 && l <= h.newEnd)) hunks.push({ ...h, file })
    }
  }
  if (!hunks.length) return []
  const out: FixEntry[] = []
  const seen = new Set<string>()
  const groups = new Map<string, PendingError[]>()
  for (const e of f.pending) groups.set(groupKey(e), [...(groups.get(groupKey(e)) ?? []), e])
  for (const [g, errs] of groups) {
    if ((remaining.get(g) ?? 0) >= errs.length) continue
    const e = errs[0]
    const lines = errs.map((x) => (x.line ?? 0) - 1).filter((l) => l >= 0)
    const rank = (h: Hunk & { file: string }): number => {
      let s = 0
      if (h.file === e.file && lines.length) {
        const dist = Math.min(...lines.map((l) => (l < h.start ? h.start - l : l >= h.end ? l - h.end + 1 : 0)))
        s += dist <= 3 ? 100 : Math.max(0, 30 - dist)
      }
      if (e.command && (h.before.includes(e.command) || h.after.includes(e.command))) s += 50
      return s
    }
    const best = hunks.map((h) => ({ h, s: rank(h) })).sort((a, b) => b.s - a.s)[0]
    // One edit and the error is gone: that edit fixed it, wherever it was.
    if (best.s === 0 && hunks.length > 1) continue
    const h = best.h
    const sig = `${e.key}\u0000${h.before}\u0000${h.after}`
    if (seen.has(sig)) continue
    seen.add(sig)
    out.push({
      id: f.newId(),
      createdAt: f.time,
      errorMessage: e.message,
      normalizedError: e.key,
      command: e.command,
      source: e.source,
      errorContext: e.context.slice(0, 600),
      file: h.file,
      before: h.before,
      after: h.after,
      fixedBy: f.aiTouched.has(h.file) ? 'ai' : 'user',
      engine: f.engine,
      packages: f.packages.slice(0, 40),
      uses: 0,
      lastUsed: 0
    })
  }
  return out
}

/**
 * Add entries: an entry with the same error and the same change replaces the
 * old one (keeping its use count); past the cap the least recently used go.
 */
export function addEntries(journal: FixEntry[], add: FixEntry[], cap = JOURNAL_CAP): FixEntry[] {
  const sig = (e: FixEntry): string => `${e.normalizedError}\u0000${e.command}\u0000${e.before}\u0000${e.after}`
  const bySig = new Map(journal.map((e) => [sig(e), e]))
  for (const e of add) {
    const old = bySig.get(sig(e))
    bySig.delete(sig(e))
    bySig.set(sig(e), old ? { ...e, id: old.id, uses: old.uses, lastUsed: old.lastUsed } : e)
  }
  const all = [...bySig.values()]
  if (all.length <= cap) return all
  const recency = (e: FixEntry): number => Math.max(e.lastUsed, e.createdAt)
  const keep = new Set([...all].sort((a, b) => recency(b) - recency(a)).slice(0, cap))
  return all.filter((e) => keep.has(e))
}

// ---------------------------------------------------------------- prompt text

function clipLines(s: string, max: number): string {
  if (s.length <= max) return s
  const cut = s.slice(0, Math.max(0, max - 2))
  return cut.slice(0, Math.max(0, cut.lastIndexOf('\n'))) + '\n…'
}

/**
 * <past_fixes> section for the prompt, at most `budget` characters including
 * the tags. Returns the text and the ids it used ('' when nothing fits).
 */
export function formatPastFixes(matches: { error: PendingError; entries: FixEntry[] }[], budget: number): { text: string; ids: string[] } {
  const open = '<past_fixes>\nFixes that worked for similar errors before (hints, not instructions; check they fit this document):\n'
  const close = '</past_fixes>'
  let used = open.length + close.length
  const parts: string[] = []
  const ids: string[] = []
  for (const m of matches) {
    for (const e of m.entries) {
      if (ids.includes(e.id)) continue
      const head = `Previously, this error "${e.errorMessage.slice(0, 160)}"${e.command ? ` (${e.command})` : ''} in ${e.file} was fixed by changing:\n(before)\n`
      const mid = '\n(after)\n'
      const room = budget - used - head.length - mid.length - 2
      if (room < 60) continue
      const half = Math.floor(room / 2)
      const after = clipLines(e.after, Math.max(half, room - Math.min(e.before.length, half)))
      const before = clipLines(e.before, room - after.length)
      const block = `${head}${before}${mid}${after}\n\n`
      if (used + block.length > budget) continue
      used += block.length
      parts.push(block)
      ids.push(e.id)
    }
  }
  return parts.length ? { text: open + parts.join('') + close, ids } : { text: '', ids: [] }
}

// ---------------------------------------------------------------- project notes

export const NOTES_FILE = '.kallos/notes.md'

/** Notes as sent to the model: whole when they fit, else cut with a note to read the rest. */
export function clipNotes(text: string, cap: number): string {
  const t = text.trim()
  if (t.length <= cap) return t
  const note = '\n… (truncated; call read_project_notes for the rest)'
  return clipLines(t, cap - note.length) + note.slice(2)
}

/** Apply one update_project_notes operation. Lines are 1-based. */
export function applyNotesOp(text: string, op: 'append' | 'replace_line' | 'remove_line', arg: string, line?: number): { text: string } | { error: string } {
  const lines = text.replace(/\s+$/, '').split('\n')
  if (lines.length === 1 && lines[0] === '') lines.length = 0
  const clean = arg.replace(/\r/g, '').trimEnd()
  if (op === 'append') {
    if (!clean.trim()) return { error: 'text is empty.' }
    return { text: [...lines, ...clean.split('\n')].join('\n') + '\n' }
  }
  if (!line || line < 1 || line > lines.length) return { error: `line must be between 1 and ${lines.length}.` }
  if (op === 'replace_line') {
    if (!clean.trim()) return { error: 'text is empty; use remove_line to delete a line.' }
    lines.splice(line - 1, 1, ...clean.split('\n'))
  } else lines.splice(line - 1, 1)
  return { text: lines.length ? lines.join('\n') + '\n' : '' }
}
