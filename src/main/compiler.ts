// Build pipeline: engine passes, bibliography, reruns and tolerant recovery.

import { spawn, type ChildProcess } from 'child_process'
import { createHash } from 'crypto'
import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve } from 'path'
import { parseLog } from '@shared/logParser'
import type { CompileRequest, CompileResult, EngineId, LogIssue, ParsedLog, RecoveredRegion, TexInfo } from '@shared/types'
import { applyStub, locateRunaway, planStub, type StubPlan } from './recovery'
import { markBroken, readyFormat, scheduleFormat } from './fastpreamble'
import { MIKTEX_NOT_SET_UP, texEnv } from './tex'

type OutputSink = (chunk: string) => void

let current: { child: ChildProcess | null; stopped: boolean } | null = null

export function stopCompile(): void {
  if (!current) return
  current.stopped = true
  const pid = current.child?.pid
  if (pid) {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
    else current.child?.kill('SIGKILL')
  }
}

function engineExe(engine: EngineId): 'pdflatex' | 'lualatex' | 'xelatex' {
  if (engine === 'lualatex' || engine === 'latexmk-lua') return 'lualatex'
  if (engine === 'xelatex' || engine === 'latexmk-xe') return 'xelatex'
  return 'pdflatex'
}

function runProc(
  exe: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  sink: OutputSink,
  timeoutMs = 5 * 60_000
): Promise<number | null> {
  return new Promise((resolvePromise) => {
    sink(`\n$ ${basename(exe)} ${args.join(' ')}\n`)
    const child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    if (current) current.child = child
    const timer = setTimeout(() => {
      sink(`\n[Kallos] Timed out after ${Math.round(timeoutMs / 1000)} s, stopping.\n`)
      stopCompile()
    }, timeoutMs)
    const onData = (d: Buffer): void => {
      const s = d.toString('utf8')
      // MiKTeX nags about updates on stderr; keep the log readable.
      sink(s.replace(/^.*major issue: So far, you have not checked for MiKTeX updates\.\r?\n?/gm, ''))
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('error', (e) => {
      sink(`\n[Kallos] Failed to start ${exe}: ${e.message}\n`)
      clearTimeout(timer)
      resolvePromise(-1)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise(code)
    })
  })
}

function mtime(p: string): number {
  try {
    return statSync(p).mtimeMs
  } catch {
    return 0
  }
}

function readText(p: string): string {
  try {
    return readFileSync(p, 'utf8')
  } catch {
    return ''
  }
}

function engineArgs(info: TexInfo, file: string, req: CompileRequest, includeDir?: string, fmt?: string | null): string[] {
  const args = ['-synctex=1', '-interaction=nonstopmode', '-file-line-error']
  // Precompiled preamble (see fastpreamble.ts).
  if (fmt) args.push(`-fmt=${fmt.replace(/\\/g, '/')}`)
  if (info.distribution === 'MiKTeX') {
    // MiKTeX's LuaTeX rejects --max-print-line (pdfTeX and XeTeX accept it).
    if (engineExe(req.engine) !== 'lualatex') args.push('--max-print-line=1000')
    args.push('--enable-installer')
    if (includeDir) args.push(`--include-directory=${includeDir}`)
  }
  // Default (restricted) shell escape stays on unless the user allows full access.
  if (req.shellEscape) args.push('-shell-escape')
  // Strict mode: stop at the first error, like a classic build.
  if (!req.tolerant) args.push('-halt-on-error')
  args.push(file)
  return args
}

function resolveLogFile(p: string | null, cwd: string): string | null {
  if (!p) return null
  return isAbsolute(p) ? resolve(p) : resolve(cwd, p)
}

function resolveIssues(
  parsed: ParsedLog,
  cwd: string,
  map?: (abs: string) => string,
  readSource: (abs: string) => string = readText,
  rootFile?: string
): ParsedLog {
  const issues = parsed.issues.map((x) => {
    let file = resolveLogFile(x.file, cwd)
    if (file && map) file = map(file)
    // TeX closes the file before reporting "File ended while scanning…".
    if (!file && x.runaway && rootFile) file = rootFile
    let line = x.line
    // "Runaway argument" errors carry no line: find where the runaway text starts.
    if (line === null && x.runaway && file && /\.(tex|ltx|tikz)$/i.test(file)) {
      line = locateRunaway(readSource(file), x.runaway)
    }
    return { ...x, file, line }
  })
  return { ...parsed, issues }
}

function bibNeeds(root: string, parsed: ParsedLog): 'biber' | 'bibtex' | null {
  const base = root.slice(0, -extname(root).length)
  const bbl = mtime(base + '.bbl')
  if (parsed.needsBiber) return 'biber'
  if (existsSync(base + '.bcf') && (!bbl || mtime(base + '.bcf') > bbl + 5000)) {
    // .bcf is rewritten every run; only re-run biber when citations are unresolved.
    if (!bbl || parsed.issues.some((i) => /Citation .* undefined|undefined references/.test(i.message))) return 'biber'
  }
  const aux = readText(base + '.aux')
  if (/\\bibdata\{/.test(aux)) {
    if (parsed.needsBibtex || !bbl) return 'bibtex'
    if (parsed.issues.some((i) => /Citation .* undefined/.test(i.message))) return 'bibtex'
  }
  return null
}

function hintsFor(parsed: ParsedLog, engine: EngineId, info: TexInfo, rootText: string): string[] {
  const hints: string[] = []
  const exe = engineExe(engine)
  if (parsed.capacityExceeded && exe === 'pdflatex') {
    hints.push('TeX ran out of memory (common with large plots, diagrams or tables). Switch the engine to LuaLaTeX: it allocates memory dynamically.')
  }
  if (parsed.fatalReason && /No pages of output/i.test(parsed.fatalReason)) {
    hints.push('The document has no content yet, so no PDF was produced. Add some text between \\begin{document} and \\end{document}.')
  }
  if (exe === 'pdflatex' && /\\usepackage(\[[^\]]*\])?\{[^}]*\b(fontspec|unicode-math|luacode|luatexja)\b/.test(rootText)) {
    hints.push('This document loads fontspec/unicode-math/luacode, which need LuaLaTeX or XeLaTeX.')
  }
  if (engine.startsWith('latexmk') && !info.perl) {
    hints.push('latexmk needs Perl, which is not installed. Use a direct engine (pdfLaTeX/LuaLaTeX) or install Strawberry Perl.')
  }
  if (parsed.missingFiles.length && info.distribution === 'TeX Live') {
    hints.push(`Missing files: ${parsed.missingFiles.join(', ')}. Install the packages with "tlmgr install <name>".`)
  }
  return hints
}

const AUX_EXT = ['.aux', '.toc', '.lof', '.lot', '.bbl', '.out', '.nav', '.snm', '.glo', '.ist']

function mirrorDirs(src: string, dst: string, depth = 0): void {
  if (depth > 6) return
  let entries: string[] = []
  try {
    entries = readdirSync(src)
  } catch {
    return
  }
  for (const e of entries) {
    if (e.startsWith('.') || e === 'node_modules') continue
    const s = join(src, e)
    try {
      if (statSync(s).isDirectory()) {
        mkdirSync(join(dst, e), { recursive: true })
        mirrorDirs(s, join(dst, e), depth + 1)
      }
    } catch {
      /* ignore */
    }
  }
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

async function recover(
  req: CompileRequest,
  info: TexInfo,
  first: ParsedLog,
  sink: OutputSink,
  passes: string[]
): Promise<{ pdf: string | null; regions: RecoveredRegion[]; dir: string; log: string } | null> {
  const projDir = dirname(req.rootFile)
  const hash = createHash('sha1').update(req.rootFile.toLowerCase()).digest('hex').slice(0, 12)
  const recDir = join(app.getPath('temp'), 'texide-recovery', hash)
  mkdirSync(recDir, { recursive: true })
  mirrorDirs(projDir, recDir)
  const base = req.rootFile.slice(0, -extname(req.rootFile).length)
  for (const ext of AUX_EXT) {
    if (existsSync(base + ext)) {
      try {
        copyFileSync(base + ext, join(recDir, basename(base) + ext))
      } catch {
        /* ignore */
      }
    }
  }

  const shadow = new Map<string, string>() // abs original path -> shadow text
  const doneByFile = new Map<string, { startLine: number; endLine: number }[]>()
  const regions: RecoveredRegion[] = []
  shadow.set(req.rootFile, readText(req.rootFile))

  const toProject = (abs: string): string => (isInside(abs, recDir) ? join(projDir, relative(recDir, abs)) : abs)
  let issues: LogIssue[] = first.issues
  let fatal = true
  let lastLog = ''
  const exe = engineExe(req.engine)
  const exePath = info.tools[exe]
  if (!exePath) return null

  for (let iter = 0; iter < 6; iter++) {
    // Pick the first error that sits in a project file and is not yet handled.
    let plan: StubPlan | null = null
    let planFile: string | null = null
    const errors = issues.filter((x) => x.severity === 'error')
    for (const err of errors) {
      const f = err.file
      if (!f || !isInside(f, projDir) && !samePath(f, req.rootFile)) continue
      if (!/\.(tex|ltx|tikz|pgf)$/i.test(f)) continue
      const text = shadow.get(f) ?? readText(f)
      const done = doneByFile.get(f) ?? []
      if (err.line !== null && done.some((d) => err.line! >= d.startLine && err.line! <= d.endLine)) continue
      plan = planStub(text, err.line, err.message, done)
      if (plan) {
        planFile = f
        break
      }
    }
    if (!plan && fatal) {
      // No located error: look for structural damage in the root file.
      const text = shadow.get(req.rootFile)!
      plan = planStub(text, null, first.fatalReason ?? 'fatal error', doneByFile.get(req.rootFile) ?? [])
      planFile = plan ? req.rootFile : null
    }
    if (!plan || !planFile) break

    const text = shadow.get(planFile) ?? readText(planFile)
    shadow.set(planFile, applyStub(text, plan))
    const done = doneByFile.get(planFile) ?? []
    done.push({ startLine: plan.startLine, endLine: plan.endLine })
    doneByFile.set(planFile, done)
    regions.push({ file: planFile, startLine: plan.startLine, endLine: plan.endLine, env: plan.env, reason: plan.reason })
    sink(`\n[Kallos] Tolerant build: skipping ${plan.env ?? 'line'} at ${basename(planFile)}:${plan.startLine}-${plan.endLine} (${plan.reason})\n`)

    for (const [orig, t] of shadow) {
      const rel = relative(projDir, orig)
      const target = join(recDir, rel)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, t, 'utf8')
    }

    const shadowRoot = join(recDir, basename(req.rootFile))
    const env =
      info.distribution === 'MiKTeX'
        ? texEnv(info)
        : texEnv(info, { TEXINPUTS: ['.', projDir, ''].join(delimiter) })
    const pdfOut = shadowRoot.slice(0, -extname(shadowRoot).length) + '.pdf'
    const before = mtime(pdfOut)
    const code = await runProc(exePath, engineArgs(info, basename(shadowRoot), req, projDir), recDir, env, sink)
    passes.push(`${exe} (recovery ${iter + 1})`)
    if (current?.stopped) return null
    lastLog = readText(shadowRoot.slice(0, -extname(shadowRoot).length) + '.log')
    const parsed = resolveIssues(parseLog(lastLog), recDir, toProject, (abs) => shadow.get(abs) ?? readText(abs), req.rootFile)
    issues = parsed.issues
    fatal = parsed.fatal
    const produced = mtime(pdfOut) > before && existsSync(pdfOut)
    if (produced && !parsed.fatal) {
      return { pdf: pdfOut, regions, dir: recDir, log: lastLog }
    }
    void code
  }
  const pdfOut = join(recDir, basename(base) + '.pdf')
  return existsSync(pdfOut) && regions.length ? { pdf: pdfOut, regions, dir: recDir, log: lastLog } : null
}

export async function compile(req: CompileRequest, info: TexInfo, sink: OutputSink): Promise<CompileResult> {
  const started = Date.now()
  current = { child: null, stopped: false }
  const cwd = dirname(req.rootFile)
  const file = basename(req.rootFile)
  const base = req.rootFile.slice(0, -extname(req.rootFile).length)
  const pdfPath = base + '.pdf'
  const logPath = base + '.log'
  const passes: string[] = []
  const rootText = readText(req.rootFile)
  const env = texEnv(info)

  const finish = (partial: Partial<CompileResult> & Pick<CompileResult, 'status'>): CompileResult => {
    const log = partial.log ?? readText(logPath)
    const parsed = partial.parsed ?? resolveIssues(parseLog(log), cwd, undefined, readText, req.rootFile)
    const res: CompileResult = {
      id: req.id,
      engine: req.engine,
      rootFile: req.rootFile,
      pdfPath: existsSync(pdfPath) ? pdfPath : null,
      recovered: false,
      recoveredRegions: [],
      recoveryDir: null,
      logPath: existsSync(logPath) ? logPath : null,
      log,
      parsed,
      durationMs: Date.now() - started,
      passes,
      hints: hintsFor(parsed, req.engine, info, rootText),
      ...partial
    }
    current = null
    return res
  }

  if (!info.found) {
    sink('[Kallos] No TeX distribution found.\n')
    return finish({ status: 'failed', log: '', parsed: parseLog('') })
  }

  const pdfBefore = mtime(pdfPath)
  const logBefore = mtime(logPath)
  const exe = engineExe(req.engine)
  // Keep the tail of the console output to diagnose engines that refuse to start.
  let captured = ''
  const out: OutputSink = (s) => {
    captured = (captured + s).slice(-60_000)
    sink(s)
  }
  const engineDidNotRun = (): CompileResult | null => {
    if (MIKTEX_NOT_SET_UP.test(captured)) {
      sink('\n[Kallos] MiKTeX refused to run: its first-time setup is not finished. Use "Finish MiKTeX setup".\n')
      return finish({
        status: 'failed',
        needsTexSetup: true,
        log: '',
        parsed: { ...parseLog(''), fatal: true, fatalReason: 'MiKTeX setup is not finished' },
        hints: ['MiKTeX has not finished its first-time setup, so it refuses to compile. Click "Finish MiKTeX setup" to fix it.']
      })
    }
    if (mtime(logPath) === logBefore) {
      // No new .log: the engine never got as far as reading the document.
      const tail = captured.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('$ ')).slice(-6).join(' | ')
      return finish({
        status: 'failed',
        log: '',
        parsed: {
          ...parseLog(''),
          fatal: true,
          fatalReason: 'The TeX engine did not run',
          issues: [{ severity: 'error', file: null, line: null, message: `The TeX engine did not run. ${tail || 'No output.'}` }]
        }
      })
    }
    return null
  }

  if (req.engine.startsWith('latexmk')) {
    const lmk = info.tools.latexmk
    if (!lmk || !info.perl) {
      sink('[Kallos] latexmk unavailable (needs Perl); falling back to the direct engine.\n')
    } else {
      const flag = req.engine === 'latexmk-lua' ? '-pdflua' : req.engine === 'latexmk-xe' ? '-pdfxe' : '-pdf'
      const args = [flag, '-f', '-synctex=1', '-interaction=nonstopmode', '-file-line-error']
      if (req.shellEscape) args.push('-shell-escape')
      args.push(file)
      await runProc(lmk, args, cwd, env, out)
      passes.push('latexmk')
      if (current?.stopped) return finish({ status: 'stopped' })
      const bad = engineDidNotRun()
      if (bad) return bad
    }
  }

  if (!passes.length) {
    const exePath = info.tools[exe]
    if (!exePath) {
      sink(`[Kallos] ${exe} not found in ${info.binDir}.\n`)
      return finish({ status: 'failed' })
    }
    let fmt = req.fast !== false ? readyFormat(req, rootText) : null
    if (fmt) sink('[Kallos] Using the precompiled preamble (fast build).\n')
    // Pass 1
    await runProc(exePath, engineArgs(info, file, req, undefined, fmt), cwd, env, out)
    passes.push(exe + (fmt ? ' (fast)' : ''))
    if (current?.stopped) return finish({ status: 'stopped' })
    const bad = engineDidNotRun()
    if (bad) return bad
    let parsed = parseLog(readText(logPath))
    if (fmt && (parsed.fatal || mtime(pdfPath) <= pdfBefore)) {
      // Never let the cache cause a failure: build again the normal way.
      sink('[Kallos] The fast build failed; building again without the precompiled preamble.\n')
      markBroken(fmt)
      fmt = null
      await runProc(exePath, engineArgs(info, file, req), cwd, env, out)
      passes.push(exe)
      parsed = parseLog(readText(logPath))
    }

    // Live preview builds stop after one pass; the next full build fixes references.
    if (!parsed.fatal && !req.quick) {
      const bib = bibNeeds(req.rootFile, parsed)
      if (bib && info.tools[bib]) {
        await runProc(info.tools[bib]!, [basename(base)], cwd, env, sink)
        passes.push(bib)
        await runProc(exePath, engineArgs(info, file, req, undefined, fmt), cwd, env, sink)
        passes.push(exe)
        parsed = parseLog(readText(logPath))
      }
      for (let k = 0; k < 2 && parsed.rerunNeeded && !parsed.fatal; k++) {
        if (current?.stopped) return finish({ status: 'stopped' })
        await runProc(exePath, engineArgs(info, file, req, undefined, fmt), cwd, env, sink)
        passes.push(exe)
        parsed = parseLog(readText(logPath))
      }
    }
    // Prepare the precompiled preamble for the next build.
    if (!fmt && req.fast !== false && !parsed.fatal && mtime(pdfPath) > pdfBefore) scheduleFormat(req, info, rootText)
  }

  if (current?.stopped) return finish({ status: 'stopped' })
  const log = readText(logPath)
  const parsed = resolveIssues(parseLog(log), cwd, undefined, readText, req.rootFile)
  const produced = mtime(pdfPath) > pdfBefore
  const errors = parsed.issues.filter((i) => i.severity === 'error').length
  const warnings = parsed.issues.filter((i) => i.severity === 'warning').length

  const emptyDocument = /No pages of output/i.test(parsed.fatalReason ?? '')
  if ((parsed.fatal || !produced) && req.tolerant && !emptyDocument) {
    sink('\n[Kallos] Build failed; trying a tolerant build that skips the broken parts...\n')
    const rec = await recover(req, info, parsed, sink, passes)
    if (current?.stopped) return finish({ status: 'stopped', log, parsed })
    if (rec?.pdf) {
      sink(`[Kallos] Tolerant build succeeded with ${rec.regions.length} skipped region(s).\n`)
      return finish({
        status: 'recovered',
        log,
        parsed,
        pdfPath: rec.pdf,
        recovered: true,
        recoveredRegions: rec.regions,
        recoveryDir: rec.dir
      })
    }
    sink('[Kallos] Tolerant build could not produce a PDF.\n')
  }

  const status = parsed.fatal || !produced ? 'failed' : errors ? 'errors' : warnings ? 'warnings' : 'success'
  return finish({ status, log, parsed })
}
