import { app } from 'electron'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { JOURNAL_CAP, type FixEntry } from '@shared/memory'

// Global (not per project): fixes carry over between projects.
const dir = (): string => join(app.getPath('userData'), 'memory')
const journalFile = (): string => join(dir(), 'fix-journal.json')

export function readJournal(): FixEntry[] {
  try {
    const v = JSON.parse(readFileSync(journalFile(), 'utf8'))
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

/** Write atomically (temp file + rename) so a crash mid-write never leaves a broken journal. */
export function writeJournal(entries: FixEntry[]): void {
  if (!Array.isArray(entries)) return
  mkdirSync(dir(), { recursive: true })
  const tmp = journalFile() + '.tmp'
  writeFileSync(tmp, JSON.stringify(entries.slice(-JOURNAL_CAP)), 'utf8')
  renameSync(tmp, journalFile())
}
