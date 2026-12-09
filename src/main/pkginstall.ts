// Install packages and document classes as soon as the document asks for them.
//
// MiKTeX installs missing files "on the fly" when an engine needs them. Kallos
// uses that: for a package that is not installed it runs a tiny hidden probe
// document (\usepackage{name}) with the installer enabled, so MiKTeX resolves
// the right package (file names and package names often differ) and its
// dependencies. TeX Live: tlmgr finds the package that contains the file.

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { TexInfo } from '@shared/types'
import { log } from './log'
import { kpseArgs, run, texEnv } from './tex'

const VALID = /^[A-Za-z][\w.-]{0,60}\.(sty|cls)$/

/** Which of these files (e.g. "listings.sty", "beamer.cls") are not installed. */
export async function missingFiles(info: TexInfo, files: string[]): Promise<string[]> {
  const want = [...new Set(files.filter((f) => VALID.test(f)))]
  if (!info.tools.kpsewhich || !want.length) return []
  const found = new Set<string>()
  for (let i = 0; i < want.length; i += 60) {
    const r = await run(info.tools.kpsewhich, kpseArgs(info, want.slice(i, i + 60)), { env: texEnv(info), timeoutMs: 30000 })
    for (const line of r.stdout.split(/\r?\n/)) {
      const name = line.trim().split(/[\\/]/).pop()
      if (name) found.add(name.toLowerCase())
    }
  }
  return want.filter((f) => !found.has(f.toLowerCase()))
}

async function located(info: TexInfo, file: string): Promise<boolean> {
  return !(await missingFiles(info, [file])).length
}

/** A distribution package found by its name (not by the file it provides). */
export interface NamedPackage {
  id: string
  installed: boolean
  /** Run-time files, e.g. "texmf/tex/latex/tikz-planets/planets.sty". */
  files: string[]
}

/** Parse `miktex packages info --template={id}|{isInstalled}|{runFiles} <name>`. */
export function parseMiktexInfo(out: string): NamedPackage | null {
  const line = out.split(/\r?\n/).find((l) => l.split('|').length >= 3)
  if (!line) return null
  const [id, installed, ...rest] = line.split('|')
  if (!id.trim()) return null
  return { id: id.trim(), installed: installed.trim() === 'true', files: rest.join('|').split(';').map((s) => s.trim()).filter(Boolean) }
}

/** Parse `tlmgr info --list <name>`. */
export function parseTlmgrInfo(out: string): NamedPackage | null {
  const id = /^package:\s+(\S+)/m.exec(out)?.[1]
  if (!id) return null
  const installed = /^installed:\s+Yes/im.test(out)
  const files = [...out.matchAll(/^\s+(\S+\.\w+)\s*$/gm)].map((m) => m[1])
  return { id, installed, files }
}

/**
 * The message when a file is missing but a package of that name exists, as with
 * \usepackage{tikz-planets}: the tikz-planets package provides planets.sty. People
 * check the package list, find the name and expect it to work.
 */
export function namedPackageMessage(file: string, pkg: NamedPackage, installedNow: boolean): string {
  const base = (p: string): string => p.split(/[\\/]/).pop()!
  const sty = pkg.files.map(base).filter((f) => /\.sty$/i.test(f)).map((f) => f.slice(0, -4))
  const cls = pkg.files.map(base).filter((f) => /\.cls$/i.test(f)).map((f) => f.slice(0, -4))
  const lead = installedNow ? `Installed ${pkg.id}, but` : pkg.installed ? `${pkg.id} is installed, but` : `The package ${pkg.id} exists, but`
  const list = (names: string[], cmd: string): string => names.slice(0, 4).map((n) => `\\${cmd}{${n}}`).join(' or ')
  const wantsClass = /\.cls$/i.test(file)
  if (!wantsClass && sty.length) return `${lead} it has no ${file}. Load it with ${list(sty, 'usepackage')}.`
  if (wantsClass && cls.length) return `${lead} it has no ${file}. Use ${list(cls, 'documentclass')}.`
  if (cls.length) return `${lead} it is a document class: use ${list(cls, 'documentclass')}.`
  if (sty.length) return `${lead} it is a package, not a class: use ${list(sty, 'usepackage')}.`
  const kinds = [...new Set(pkg.files.map(base).map((f) => /\.(\w+)$/.exec(f)?.[1]?.toLowerCase()).filter((x): x is string => !!x && x !== 'tpm'))]
  return `${lead} it has no LaTeX package or class file, so ${wantsClass ? '\\documentclass' : '\\usepackage'} cannot load it${kinds.length ? ` (it contains ${kinds.slice(0, 4).map((k) => '.' + k).join(', ')} files)` : ''}.`
}

/** MiKTeX: look up a package by name and install it when it is not installed yet. */
async function miktexByName(info: TexInfo, name: string, file: string, sink: (s: string) => void): Promise<string | null> {
  const cli = info.binDir ? join(info.binDir, 'miktex.exe') : ''
  if (!cli || !existsSync(cli)) return null
  const query = async (n: string): Promise<NamedPackage | null> => {
    const r = await run(cli, ['packages', 'info', '--template={id}|{isInstalled}|{runFiles}', n], { env: texEnv(info), timeoutMs: 60_000 })
    return r.code === 0 ? parseMiktexInfo(r.stdout) : null
  }
  let pkg = await query(name)
  if (!pkg && name !== name.toLowerCase()) pkg = await query(name.toLowerCase())
  if (!pkg) return null
  let installedNow = false
  if (!pkg.installed) {
    sink(`[Kallos] ${file} not found; installing the MiKTeX package ${pkg.id}…\n`)
    const t0 = Date.now()
    const r = await run(cli, ['packages', 'install', pkg.id], { env: texEnv(info), timeoutMs: 6 * 60_000 })
    const after = await query(pkg.id)
    installedNow = !!after?.installed
    log(installedNow ? 'info' : 'warn', `auto-install package ${pkg.id} (for ${file}): ${installedNow ? 'ok' : 'failed'}`, { ms: Date.now() - t0, code: r.code })
    if (!installedNow) return `MiKTeX has a package named ${pkg.id}, but installing it failed. ${(r.stderr || r.stdout).trim().split(/\r?\n/).pop() ?? ''}`.trim()
  }
  return namedPackageMessage(file, pkg, installedNow)
}

/** TeX Live: the same lookup with tlmgr. */
async function tlmgrByName(info: TexInfo, tlmgr: string, name: string, file: string, sink: (s: string) => void): Promise<string | null> {
  const r = await run(tlmgr, ['info', '--list', name], { env: texEnv(info), timeoutMs: 120_000 })
  const pkg = r.code === 0 ? parseTlmgrInfo(r.stdout) : null
  if (!pkg) return null
  let installedNow = false
  if (!pkg.installed) {
    sink(`[Kallos] ${file} not found; installing the TeX Live package ${pkg.id}…\n`)
    const i = await run(tlmgr, ['install', pkg.id], { env: texEnv(info), timeoutMs: 6 * 60_000 })
    installedNow = i.code === 0
    if (!installedNow) return `TeX Live has a package named ${pkg.id}, but installing it failed (tlmgr may need administrator rights).`
  }
  return namedPackageMessage(file, pkg, installedNow)
}

/** Install the package/class that provides `file`. Resolves when done. */
export async function installFor(info: TexInfo, file: string, sink: (s: string) => void): Promise<{ ok: boolean; message: string }> {
  if (!VALID.test(file)) return { ok: false, message: 'Not a package or class name.' }
  const name = file.replace(/\.(sty|cls)$/, '')
  const isClass = file.endsWith('.cls')
  if (info.distribution === 'MiKTeX') {
    const engine = info.tools.pdflatex
    if (!engine) return { ok: false, message: 'pdflatex was not found.' }
    const dir = join(tmpdir(), 'kallos-install', `${name}-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    const doc = isClass ? `\\documentclass{${name}}\\begin{document}x\\end{document}\n` : `\\documentclass{article}\\usepackage{${name}}\\begin{document}x\\end{document}\n`
    writeFileSync(join(dir, 'probe.tex'), doc)
    sink(`[Kallos] Installing ${file} with MiKTeX…\n`)
    const t0 = Date.now()
    const r = await run(engine, ['-interaction=batchmode', '--enable-installer', '-halt-on-error', 'probe.tex'], { cwd: dir, env: texEnv(info), timeoutMs: 6 * 60_000 })
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* temp folder in use */
    }
    const ok = await located(info, file)
    log(ok ? 'info' : 'warn', `auto-install ${file}: ${ok ? 'ok' : 'failed'}`, { ms: Date.now() - t0, code: r.code })
    if (ok) return { ok, message: `${name} installed.` }
    // No package provides the file; maybe one is *named* like it (tikz-planets -> planets.sty).
    const named = await miktexByName(info, name, file, sink).catch(() => null)
    if (named) sink(`[Kallos] ${named}\n`)
    return { ok, message: named ?? `MiKTeX has no package named ${name} and none that provides ${file}.` }
  }
  if (info.distribution === 'TeX Live') {
    const tlmgr = info.binDir ? ['tlmgr.bat', 'tlmgr'].map((t) => join(info.binDir!, t)).find((p) => existsSync(p)) : undefined
    if (!tlmgr) return { ok: false, message: 'tlmgr was not found.' }
    const s = await run(tlmgr, ['search', '--global', '--file', `/${file}`], { env: texEnv(info), timeoutMs: 120_000 })
    const pkg = /^(\S+):\s*$/m.exec(s.stdout)?.[1]
    if (!pkg) {
      const named = await tlmgrByName(info, tlmgr, name, file, sink).catch(() => null)
      return { ok: false, message: named ?? `TeX Live has no package named ${name} and none that provides ${file}.` }
    }
    sink(`[Kallos] Installing ${pkg} with tlmgr…\n`)
    const r = await run(tlmgr, ['install', pkg], { env: texEnv(info), timeoutMs: 6 * 60_000 })
    const ok = await located(info, file)
    return ok ? { ok, message: `${pkg} installed.` } : { ok, message: (r.stderr || r.stdout).trim().split(/\r?\n/).slice(-2).join(' ') || `Could not install ${pkg} (tlmgr may need administrator rights).` }
  }
  return { ok: false, message: 'Automatic installation needs MiKTeX or TeX Live.' }
}
