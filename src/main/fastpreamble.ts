// Faster builds: precompile the preamble into a format file (mylatexformat).
//
// Loading packages such as pgfplots, TikZ libraries or circuitikz is usually
// most of a build. After a normal build Kallos dumps everything up to
// \begin{document} into a format in the background; later builds load that
// format and skip the preamble (often 2-4x faster). The format is rebuilt when
// the preamble or a local .sty/.cls/.tex file changes. pdfLaTeX and XeLaTeX only
// (LuaTeX cannot dump fonts loaded at run time).

import { app } from 'electron'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'fs'
import { basename, dirname, join } from 'path'
import type { CompileRequest, TexInfo } from '@shared/types'
import { log } from './log'
import { run, texEnv } from './tex'

const building = new Set<string>()
/** Preamble hashes whose format failed to build or to compile: never retried. */
const broken = new Set<string>()

function engineOf(req: CompileRequest): 'pdflatex' | 'xelatex' | null {
  if (req.engine === 'pdflatex') return 'pdflatex'
  if (req.engine === 'xelatex') return 'xelatex'
  return null
}

/** Text before \begin{document} (ignoring commented-out occurrences), or null. */
export function preambleOf(text: string): string | null {
  const re = /^[^%\n]*?\\begin\s*\{document\}/m
  const m = re.exec(text)
  if (!m) return null
  return text.slice(0, m.index + m[0].indexOf('\\begin'))
}

function localDeps(dir: string): string {
  // Local packages/classes/inputs can change what the preamble does.
  let sig = ''
  try {
    for (const f of readdirSync(dir).sort()) {
      if (!/\.(sty|cls|tex|cfg|def|clo|fd|ldf|tikz)$/i.test(f)) continue
      try {
        sig += `${f}:${statSync(join(dir, f)).mtimeMs};`
      } catch {
        /* gone */
      }
    }
  } catch {
    /* unreadable */
  }
  return sig
}

function cacheDir(root: string): string {
  const id = createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 16)
  return join(app.getPath('userData'), 'formats', id)
}

function hashFor(req: CompileRequest, preamble: string, rootText: string): string {
  // The root file itself is excluded except for its preamble: editing the body keeps the format.
  void rootText
  return createHash('sha1')
    .update(`${req.engine}|${req.shellEscape}|${preamble}|${localDeps(dirname(req.rootFile))}`)
    .digest('hex')
    .slice(0, 20)
}

/** Path (without .fmt) of a ready format for this build, or null. */
export function readyFormat(req: CompileRequest, rootText: string): string | null {
  if (!engineOf(req)) return null
  const pre = preambleOf(rootText)
  if (!pre || /\\endofdump|\\usepackage\s*(\[[^\]]*\])?\s*\{[^}]*\b(minted|pythontex|tikzexternal)\b/.test(pre)) return null
  const h = hashFor(req, pre, rootText)
  if (broken.has(h)) return null
  const p = join(cacheDir(req.rootFile), h)
  return existsSync(p + '.fmt') ? p : null
}

export function markBroken(fmtPath: string): void {
  broken.add(basename(fmtPath))
}

/** Build the format in the background (no-op if it exists, is being built, or failed before). */
export function scheduleFormat(req: CompileRequest, info: TexInfo, rootText: string): void {
  const engine = engineOf(req)
  const exe = engine ? info.tools[engine] : null
  if (!engine || !exe) return
  const pre = preambleOf(rootText)
  if (!pre || /\\endofdump/.test(pre)) return
  const h = hashFor(req, pre, rootText)
  const dir = cacheDir(req.rootFile)
  if (broken.has(h) || building.has(req.rootFile) || existsSync(join(dir, h + '.fmt'))) return
  building.add(req.rootFile)
  mkdirSync(dir, { recursive: true })
  const args = ['-ini', '-interaction=batchmode', `-jobname=${h}`, `-output-directory=${dir}`]
  if (info.distribution === 'MiKTeX') args.push('--enable-installer')
  if (req.shellEscape) args.push('-shell-escape')
  args.push(`&${engine}`, 'mylatexformat.ltx', basename(req.rootFile))
  const t0 = Date.now()
  void run(exe, args, { cwd: dirname(req.rootFile), timeoutMs: 180_000, env: texEnv(info) })
    .then(() => {
      const ok = existsSync(join(dir, h + '.fmt'))
      log(ok ? 'info' : 'warn', `fast preamble: format ${ok ? 'built' : 'failed'}`, { root: req.rootFile, ms: Date.now() - t0 })
      if (!ok) broken.add(h)
      // Keep only the newest format (they are ~30 MB each).
      for (const f of readdirSync(dir)) {
        if (!f.startsWith(h) && /\.(fmt|log)$/.test(f)) rmSync(join(dir, f), { force: true })
        if (f === h + '.log' && ok) rmSync(join(dir, f), { force: true })
      }
    })
    .catch((e) => {
      broken.add(h)
      log('warn', 'fast preamble: error', String(e))
    })
    .finally(() => building.delete(req.rootFile))
}

