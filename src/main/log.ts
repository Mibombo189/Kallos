// Small persistent log (%APPDATA%\Kallos\logs\kallos.log) for diagnosing user reports.
import { app } from 'electron'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'fs'
import { join } from 'path'

let file: string | null = null

function target(): string {
  if (file) return file
  const dir = join(app.getPath('userData'), 'logs')
  mkdirSync(dir, { recursive: true })
  file = join(dir, 'kallos.log')
  try {
    if (statSync(file).size > 2_000_000) renameSync(file, join(dir, 'texide.old.log'))
  } catch {
    /* no log yet */
  }
  return file
}

export function log(level: 'info' | 'warn' | 'error', msg: string, extra?: unknown): void {
  try {
    const line = `${new Date().toISOString()} ${level.toUpperCase()} ${msg}${extra !== undefined ? ' ' + safe(extra) : ''}\n`
    appendFileSync(target(), line, 'utf8')
  } catch {
    /* logging must never throw */
  }
}

function safe(x: unknown): string {
  if (x instanceof Error) return `${x.name}: ${x.message}\n${x.stack ?? ''}`
  try {
    return JSON.stringify(x)
  } catch {
    return String(x)
  }
}

export function logPath(): string {
  return target()
}
