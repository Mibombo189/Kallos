// Detection of the TeX distribution (MiKTeX / TeX Live) and its tools.

import { execFile } from 'child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { basename, join, delimiter, dirname } from 'path'
import type { TexInfo } from '@shared/types'
import { fileNameStems } from '@shared/latexScan'

const TOOLS = [
  'pdflatex',
  'lualatex',
  'xelatex',
  'latexmk',
  'biber',
  'bibtex',
  'synctex',
  'kpsewhich',
  'makeindex'
] as const

function exe(name: string): string {
  return process.platform === 'win32' ? `${name}.exe` : name
}

function candidateBinDirs(override: string): string[] {
  const dirs: string[] = []
  if (override) dirs.push(override)
  for (const p of (process.env.PATH ?? '').split(delimiter)) if (p) dirs.push(p)
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? ''
    const pf = process.env.ProgramFiles ?? 'C:\\Program Files'
    dirs.push(join(local, 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64'))
    dirs.push(join(pf, 'MiKTeX', 'miktex', 'bin', 'x64'))
    // TeX Live: C:\texlive\<year>\bin\windows (2023+) or \win32 (older)
    try {
      const years = readdirSync('C:\\texlive').filter((y) => /^\d{4}$/.test(y)).sort().reverse()
      for (const y of years) {
        dirs.push(join('C:\\texlive', y, 'bin', 'windows'))
        dirs.push(join('C:\\texlive', y, 'bin', 'win32'))
      }
    } catch {
      /* no TeX Live */
    }
  } else {
    dirs.push('/Library/TeX/texbin', '/usr/local/bin', '/usr/bin')
  }
  return [...new Set(dirs)]
}

export function run(
  file: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { cwd: opts.cwd, timeout: opts.timeoutMs ?? 20000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: opts.env },
      (err, stdout, stderr) => {
        const code = err && typeof (err as NodeJS.ErrnoException).code === 'number' ? Number((err as NodeJS.ErrnoException).code) : err ? 1 : 0
        resolve({ code, stdout: String(stdout), stderr: String(stderr) })
      }
    )
  })
}

let cached: TexInfo | null = null

export async function detectTex(override = '', force = false): Promise<TexInfo> {
  if (cached && !force) return cached
  const problems: string[] = []
  let binDir: string | null = null
  for (const d of candidateBinDirs(override)) {
    if (existsSync(join(d, exe('pdflatex'))) || existsSync(join(d, exe('lualatex')))) {
      binDir = d.replace(/[\\/]+$/, '') // PATH entries may end with a backslash
      break
    }
  }
  const tools: Record<string, string | null> = {}
  for (const t of TOOLS) {
    const p = binDir ? join(binDir, exe(t)) : null
    tools[t] = p && existsSync(p) ? p : null
  }

  let version: string | null = null
  let distribution: TexInfo['distribution'] = null
  let needsSetup = false
  if (binDir) {
    if (/miktex/i.test(binDir)) distribution = 'MiKTeX'
    else if (/texlive/i.test(binDir)) distribution = 'TeX Live'
    const probe = tools.pdflatex ?? tools.lualatex
    if (probe) {
      // Actually run the engine: finding the .exe is not enough (MiKTeX may refuse to run).
      const r = await run(probe, ['--version'], { env: texEnv({ binDir, perl: null } as TexInfo) })
      const out = `${r.stdout}\n${r.stderr}`
      if (MIKTEX_NOT_SET_UP.test(out)) {
        needsSetup = true
        problems.push(
          'MiKTeX has not finished its first-time setup, so it refuses to compile. Use "Finish MiKTeX setup" (Settings › Build & TeX).'
        )
      }
      const lines = out.split(/\r?\n/).filter((l) => l.trim() && !MIKTEX_TRACE_LINE.test(l))
      version = (lines.find((l) => /pdfTeX|LuaTeX|LuaHBTeX|XeTeX|MiKTeX|TeX Live/i.test(l)) ?? lines[0] ?? '').trim() || null
      if (/MiKTeX/i.test(out)) distribution = 'MiKTeX'
      else if (/TeX Live/i.test(out)) distribution = 'TeX Live'
      distribution ??= 'Unknown'
      if (r.code !== 0 && !needsSetup) problems.push(`The TeX engine failed to start (exit code ${r.code}).`)
    }
  } else {
    problems.push('No TeX distribution found. Install MiKTeX (https://miktex.org) or TeX Live, or set the bin folder in Settings.')
  }

  // latexmk needs Perl (TeX Live ships one on Windows; MiKTeX does not).
  let perl: string | null = null
  for (const d of candidateBinDirs('')) {
    if (existsSync(join(d, exe('perl')))) {
      perl = join(d, exe('perl'))
      break
    }
  }
  if (!perl && process.platform === 'win32') {
    for (const p of ['C:\\Strawberry\\perl\\bin\\perl.exe', 'C:\\Program Files\\Git\\usr\\bin\\perl.exe']) {
      if (existsSync(p)) {
        perl = p
        break
      }
    }
  }
  if (binDir && tools.latexmk && !perl) problems.push('latexmk needs Perl, which was not found. Direct engines still work.')
  if (binDir && !tools.synctex) problems.push('synctex tool not found: PDF <-> source jump is disabled.')

  cached = { found: !!binDir, distribution, binDir, version, tools, perl, problems, needsSetup }
  return cached
}

/** MiKTeX prints this when its per-user setup is incomplete (never finished / not registered). */
export const MIKTEX_NOT_SET_UP = /fresh TeX installation|Please finish the setup/i
/** MiKTeX's own trace lines that leak to stdout when its logging is not configured. */
const MIKTEX_TRACE_LINE = /^\s*\d+ \[0x[0-9a-f]+\] (INFO|WARN|ERROR|DEBUG|FATAL)\b/i

/**
 * Finish a MiKTeX installation from inside Kallos (runs as the current user):
 * register a per-user install if MiKTeX lost track of it, refresh the package
 * database, record the first update check, and allow on-the-fly package installs
 * so builds never block on a dialog.
 */
export async function finishMikTexSetup(info: TexInfo, sink: (s: string) => void): Promise<boolean> {
  if (!info.binDir || info.distribution !== 'MiKTeX') {
    sink('This repair only applies to MiKTeX.\n')
    return false
  }
  const initexmf = join(info.binDir, exe('initexmf'))
  const miktex = join(info.binDir, exe('miktex'))
  const env = texEnv(info)
  const step = async (label: string, file: string, args: string[], timeoutMs = 180_000): Promise<boolean> => {
    sink(`\n> ${label}\n`)
    const r = await run(file, args, { env, timeoutMs })
    const text = `${r.stdout}${r.stderr}`
      .split(/\r?\n/)
      .filter((l) => l.trim() && !MIKTEX_TRACE_LINE.test(l))
      .join('\n')
    if (text) sink(text.slice(-3000) + '\n')
    sink(r.code === 0 ? '  ok\n' : `  failed (exit ${r.code})\n`)
    return r.code === 0
  }
  // A per-user install lives in <root>\miktex\bin\x64. If MiKTeX does not know
  // that root (its registry entry is missing), register it again.
  const root = info.binDir.replace(/[\\/]miktex[\\/]bin[\\/]x64$/i, '')
  const isUserInstall = root !== info.binDir && /\\AppData\\Local\\/i.test(root)
  if (isUserInstall) {
    const cur = await run(initexmf, ['--show-config-value=[Core]UserInstall'], { env })
    const known = cur.stdout
      .split(/\r?\n/)
      .filter((l) => l.trim() && !MIKTEX_TRACE_LINE.test(l))
      .join('')
      .trim()
    if (known.toLowerCase() !== root.toLowerCase()) {
      await step(`Register the per-user MiKTeX installation (${root})`, initexmf, [`--set-config-value=[Core]UserInstall=${root}`])
      await step('Mark it as a per-user (not shared) setup', initexmf, ['--set-config-value=[Core]SharedSetup=0'])
    }
  }
  await step('Allow automatic installation of missing packages', initexmf, ['--set-config-value=[MPM]AutoInstall=1'])
  await step('Refresh the package database', miktex, ['packages', 'update-package-database'], 600_000)
  await step('Check for updates (completes the first-time setup)', miktex, ['packages', 'check-update'], 600_000)
  await step('Refresh the file name database', initexmf, ['--update-fndb'], 600_000)
  const after = await detectTex('', true)
  sink(after.needsSetup ? '\nMiKTeX still reports an unfinished setup. Open "MiKTeX Console" once and click "Check for updates".\n' : '\nMiKTeX is ready.\n')
  return !after.needsSetup
}

/** Environment for spawned TeX tools: bin dir first on PATH, wide log lines. */
export function texEnv(info: TexInfo, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const pathParts = [info.binDir, info.perl ? join(info.perl, '..') : null].filter(Boolean) as string[]
  return {
    ...process.env,
    PATH: [...pathParts, process.env.PATH ?? ''].join(delimiter),
    max_print_line: '1000',
    error_line: '254',
    half_error_line: '238',
    ...extra
  }
}

/**
 * Arguments for a kpsewhich lookup. MiKTeX's kpsewhich installs missing files on
 * the fly when automatic installation is on (or asks in a dialog), so lookups
 * explicitly disable that: looking a file up must never install anything.
 */
export function kpseArgs(info: TexInfo, names: string[]): string[] {
  return info.distribution === 'MiKTeX' ? ['--miktex-disable-installer', ...names] : names
}

const folderCache = new Map<string, { path: string; dir: string; mtime: number; names: string[]; stems: string[] }>()

/**
 * The folder of the package a completion file describes ("beamerbasethemes" -> the
 * beamer folder): the other TeX file names there (no extension) and the words the
 * package's source builds file names from. Confirms file families (renderer
 * editor/placeholders.ts). Cached by the folder's modification time.
 * shortcut: one folder (and its subfolders); a family installed elsewhere is missed.
 */
export async function packageFolder(info: TexInfo, cwlName: string): Promise<{ files: string[]; stems: string[] }> {
  const none = { files: [], stems: [] }
  if (!/^[\w.-]+$/.test(cwlName)) return none
  const file = cwlName.startsWith('class-') ? `${cwlName.slice(6)}.cls` : `${cwlName}.sty`
  let c = folderCache.get(file)
  if (!c) {
    // Not cached when missing: the package may be installed later (on the first compile).
    const p = await kpsewhich(info, file)
    if (!p) return none
    c = { path: p, dir: dirname(p), mtime: -1, names: [], stems: [] }
    folderCache.set(file, c)
  }
  const mtime = statSync(c.dir, { throwIfNoEntry: false })?.mtimeMs ?? 0
  if (mtime !== c.mtime) {
    try {
      c.stems = [...fileNameStems(readFileSync(c.path, 'latin1'))]
    } catch {
      c.stems = []
    }
    const names: string[] = []
    const walk = (d: string, depth: number): void => {
      let entries: import('fs').Dirent[]
      try {
        entries = readdirSync(d, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (names.length >= 5000) return
        if (e.isDirectory()) {
          if (depth < 3) walk(join(d, e.name), depth + 1)
        } else {
          const m = /^(.+?)(?:\.code)?\.(sty|tex)$/.exec(e.name)
          if (m) names.push(m[1])
        }
      }
    }
    walk(c.dir, 0)
    const own = basename(file).replace(/\.\w+$/, '')
    c.names = [...new Set(names)].filter((n) => n !== own)
    c.mtime = mtime
  }
  return { files: c.names, stems: c.stems }
}

export async function kpsewhich(info: TexInfo, name: string, cwd?: string): Promise<string | null> {
  if (!info.tools.kpsewhich) return null
  const r = await run(info.tools.kpsewhich, kpseArgs(info, [name]), { cwd, env: texEnv(info) })
  const p = r.stdout.split(/\r?\n/)[0]?.trim()
  return p && existsSync(p) ? p : null
}
