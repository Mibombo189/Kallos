// AI memory in the IDE: learns which edits fixed build errors (fix journal,
// global) and keeps project notes (<project>/.kallos/notes.md). Everything is
// off unless AI assistance and the matching setting are on.

import type { CompileResult, LogIssue } from '@shared/types'
import { aiConfig } from '@shared/types'
import {
  addEntries,
  applyNotesOp,
  clipNotes,
  findFixes,
  fixesFromCompile,
  formatPastFixes,
  memoryBudget,
  normalizeError,
  NOTES_FILE,
  type FixEntry,
  type PendingError
} from '@shared/memory'
import { appendSession, lastSession, SESSIONS_FILE } from '@shared/context'
import { api } from '../api'
import { allEntries, getOpenText, onModelOpen, replaceContent } from '../editor/models'
import { merged } from '../editor/projectIndex'
import { absFromProject, engineLabel, openFile, projectRelative } from '../project'
import { getState, useStore } from '../store'

const learning = (): boolean => getState().settings.aiEnabled && getState().settings.aiLearnFixes
const notesOn = (): boolean => getState().settings.aiEnabled && getState().settings.aiProjectNotes
export const isLocalAi = (): boolean => !!aiConfig(getState().settings).provider.local

// ---------------------------------------------------------------- fix journal

let journal: FixEntry[] | null = null
let loading: Promise<FixEntry[]> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

async function loadJournal(): Promise<FixEntry[]> {
  if (journal) return journal
  loading ??= api.memory.read().catch(() => [])
  journal = await loading
  return journal
}

function persist(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => void api.memory.write(journal ?? []), 300)
}

export async function journalCount(): Promise<number> {
  return (await loadJournal()).length
}

export async function clearJournal(): Promise<void> {
  journal = []
  if (saveTimer) clearTimeout(saveTimer)
  await api.memory.write([])
}

/** Project-relative path, or null for files outside the project and the notes folder. */
function rel(abs: string | null | undefined): string | null {
  if (!abs) return null
  const r = projectRelative(abs)
  return r === abs || r.startsWith('.kallos/') ? null : r
}

export function toPending(issues: LogIssue[]): PendingError[] {
  return issues
    .filter((i) => i.severity === 'error')
    .map((i) => {
      const n = normalizeError(i.message, i.context)
      return { message: i.message, key: n.key, command: n.command, source: i.source ?? null, file: rel(i.file) ?? '', line: i.line, context: i.context ?? '' }
    })
}

async function readRel(r: string): Promise<string | undefined> {
  const abs = absFromProject(r)
  if (!abs) return undefined
  return getOpenText(abs) ?? (await api.fs.read(abs).then((t) => t.replace(/\r\n/g, '\n')).catch(() => undefined))
}

/** Open project files as they were when a build started. */
function snapshotOpen(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const e of allEntries()) {
    const r = rel(e.path)
    if (r) out[r] = e.model.getValue()
  }
  return out
}

// Errors of the last failed build, with the file texts it was built from.
let pending: { root: string; errors: PendingError[]; before: Record<string, string> } | null = null
let startSnap: Record<string, string> = {}
let aiTouched = new Set<string>()

/** Called by the edit tools before they change a file. */
export function noteAiEdit(abs: string, before: string | null): void {
  const r = rel(abs)
  if (!r || !pending) return
  aiTouched.add(r)
  pending.before[r] ??= before ?? ''
}

async function onResult(r: CompileResult, snap: Record<string, string>): Promise<void> {
  if (!learning() || !getState().projectRoot) {
    pending = null
    return
  }
  if (pending && pending.root !== r.rootFile) return // another document; keep waiting for this one
  const errors = toPending(r.parsed.issues)
  if (pending) {
    const now = { ...snap }
    for (const f of Object.keys(pending.before)) if (now[f] === undefined) now[f] = (await readRel(f)) ?? ''
    const add = fixesFromCompile({
      pending: pending.errors,
      errors,
      fatal: r.parsed.fatal,
      before: pending.before,
      now,
      aiTouched,
      engine: r.engine,
      packages: merged().packages,
      time: Date.now(),
      newId: () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
    })
    if (add.length) {
      journal = addEntries(await loadJournal(), add)
      persist()
    }
  }
  aiTouched = new Set()
  if (!errors.length) {
    pending = null
    return
  }
  const before = { ...snap }
  for (const e of errors) if (e.file && before[e.file] === undefined) before[e.file] = (await readRel(e.file)) ?? ''
  pending = { root: r.rootFile, errors, before }
}

// Snapshot when a build starts; learn after its result is on screen.
useStore.subscribe((s, prev) => {
  if (s.compileId !== prev.compileId && s.compiling) startSnap = learning() ? snapshotOpen() : {}
  if (s.lastResult && s.lastResult !== prev.lastResult) {
    const snap = startSnap
    const r = s.lastResult
    setTimeout(() => void onResult(r, snap).catch(() => undefined), 0)
  }
  if (s.projectRoot !== prev.projectRoot) pending = null
})

// A file opened after a failed build: its text now is its text at that build.
onModelOpen((path, model) => {
  const r = rel(path)
  if (r && pending && pending.before[r] === undefined) pending.before[r] = model.getValue()
})

/**
 * <past_fixes> for up to 3 of the given errors (the first ones first), within
 * the provider's budget. Marks the entries it shows as used.
 */
export async function pastFixesText(errors: PendingError[]): Promise<string> {
  if (!learning() || !errors.length) return ''
  const j = await loadJournal()
  if (!j.length) return ''
  const seen = new Set<string>()
  const matches: { error: PendingError; entries: FixEntry[] }[] = []
  for (const e of errors) {
    const g = `${e.key}\u0000${e.command}`
    if (seen.has(g)) continue
    seen.add(g)
    matches.push({ error: e, entries: findFixes(j, e) })
    if (matches.length === 3) break
  }
  const { text, ids } = formatPastFixes(matches, memoryBudget(isLocalAi()).fixes)
  if (ids.length) {
    const t = Date.now()
    journal = j.map((e) => (ids.includes(e.id) ? { ...e, uses: e.uses + 1, lastUsed: t } : e))
    persist()
  }
  return text
}

// ---------------------------------------------------------------- project notes

const notesPath = (): string | null => absFromProject(NOTES_FILE)

export async function readNotes(): Promise<string | null> {
  const p = notesPath()
  if (!p) return null
  const open = getOpenText(p)
  if (open !== undefined) return open
  return api.fs.read(p).catch(() => null)
}

async function writeNotes(text: string): Promise<void> {
  const p = notesPath()
  if (p) await replaceContent(p, text)
}

function seedText(): string {
  const st = getState()
  const m = merged()
  const bib = m.packages.includes('biblatex')
    ? `biblatex (backend: ${(m.packageOptions.biblatex ?? []).find((o) => o.startsWith('backend='))?.slice(8) ?? 'biber'})`
    : m.bibEntries.length
      ? 'BibTeX'
      : 'none found'
  return [
    '# Project notes',
    '',
    'Durable facts about this project. The AI assistant reads them on every turn and adds to them; edit freely.',
    '',
    `- Main document: ${st.rootFile ? projectRelative(st.rootFile) : 'not set'}`,
    `- Engine: ${engineLabel(st.engine)}`,
    `- Document class: ${m.documentClass ?? 'unknown'}`,
    `- Bibliography: ${bib}`,
    ''
  ].join('\n')
}

/** Create notes.md with a short seed from the project index, only if it does not exist. */
export async function seedNotes(): Promise<void> {
  const p = notesPath()
  if (!notesOn() || !p || (await api.fs.exists(p))) return
  await writeNotes(seedText())
}

/** <project_notes> section, '' when off or empty. */
export async function notesSection(): Promise<string> {
  if (!notesOn()) return ''
  const t = (await readNotes())?.trim()
  return t ? `<project_notes file="${NOTES_FILE}">\n${clipNotes(t, memoryBudget(isLocalAi()).notes)}\n</project_notes>` : ''
}

export async function updateNotes(op: 'append' | 'replace_line' | 'remove_line', text: string, line?: number): Promise<{ text: string } | { error: string }> {
  // A missing file starts from the seed, so the first fact lands under the basics.
  const r = applyNotesOp((await readNotes()) ?? seedText(), op, text, line)
  if ('text' in r) await writeNotes(r.text)
  return r
}

export async function openNotes(): Promise<void> {
  const p = notesPath()
  if (!p) return getState().toast('Open a project folder first.')
  if (!(await api.fs.exists(p))) await writeNotes(seedText())
  await openFile(p)
}

// ---------------------------------------------------------------- session summaries

const sessionsPath = (root: string): string => `${root.replace(/[\\/]+$/, '')}/${SESSIONS_FILE}`

/** The previous chat's summary for a new chat's <ide_state>, '' when off or none. */
export async function lastSessionSection(capTokens: number): Promise<string> {
  const root = getState().projectRoot
  if (!notesOn() || !root) return ''
  const last = lastSession(await api.fs.read(sessionsPath(root)).catch(() => ''), capTokens)
  return last ? `<last_session file="${SESSIONS_FILE}">\n${last}\n</last_session>` : ''
}

/**
 * Add a chat summary to <root>/.kallos/sessions.md; `update` replaces the entry
 * this chat wrote before. Not as a guest; a read-only folder is skipped.
 * Returns whether it was written.
 */
export async function saveSession(root: string | null, summary: string, update: boolean): Promise<boolean> {
  if (!root || !summary.trim() || !notesOn() || getState().collab?.role === 'guest') return false
  const p = sessionsPath(root)
  const d = new Date()
  const two = (n: number): string => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
  const text = appendSession(await api.fs.read(p).catch(() => ''), summary, date, 5, update)
  return replaceContent(p, text).then(() => true, () => false)
}
