import { type WebContents } from 'electron'
import { existsSync, mkdirSync, promises as fsp, readdirSync, statSync, watch, type FSWatcher } from 'fs'
import { createHash } from 'crypto'
import { tmpdir } from 'os'
import { basename, dirname, extname, join, parse, resolve, sep } from 'path'
import type { ConflictChoice, FileNode, ImportResult, PackageSearchHit, PathStat, TexInfo } from '@shared/types'
import { kpsewhich, run, texEnv } from './tex'

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.kallos', '.texide', '__pycache__'])

export function listTree(root: string, depth = 0): FileNode {
  const node: FileNode = { name: basename(root) || root, path: root, type: 'dir', children: [] }
  if (depth > 8) return node
  let entries: string[] = []
  try {
    entries = readdirSync(root)
  } catch {
    return node
  }
  const dirs: FileNode[] = []
  const files: FileNode[] = []
  for (const e of entries) {
    if (SKIP_DIRS.has(e)) continue
    const p = join(root, e)
    let st
    try {
      st = statSync(p)
    } catch {
      continue
    }
    if (st.isDirectory()) dirs.push(listTree(p, depth + 1))
    else files.push({ name: e, path: p, type: 'file' })
  }
  const byName = (a: FileNode, b: FileNode): number => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  node.children = [...dirs.sort(byName), ...files.sort(byName)]
  return node
}

let watcher: FSWatcher | null = null
const fsListeners = new Set<(root: string, paths: string[]) => void>()

/** Extra listeners for changes in the watched folder (collaboration pushes them to guests). */
export function addFsListener(l: (root: string, paths: string[]) => void): () => void {
  fsListeners.add(l)
  return () => fsListeners.delete(l)
}
let timer: NodeJS.Timeout | null = null
const changed = new Set<string>()

export function watchFolder(root: string | null, wc: WebContents): void {
  watcher?.close()
  watcher = null
  if (!root) return
  try {
    watcher = watch(root, { recursive: true }, (_evt, filename) => {
      if (!filename) return
      const f = String(filename)
      if (f.split(/[\\/]/).some((part) => SKIP_DIRS.has(part))) return
      changed.add(join(root, f))
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        const list = [...changed]
        changed.clear()
        if (!wc.isDestroyed()) wc.send('fs:changed', list)
        for (const l of fsListeners) l(root, list)
      }, 250)
    })
  } catch {
    /* watching is best-effort */
  }
}

export async function readText(p: string): Promise<string> {
  return fsp.readFile(p, 'utf8')
}

export async function writeText(p: string, content: string): Promise<void> {
  mkdirSync(dirname(p), { recursive: true })
  await fsp.writeFile(p, content, 'utf8')
}

export async function readBinary(p: string): Promise<Uint8Array> {
  const b = await fsp.readFile(p)
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
}

export async function createFile(p: string): Promise<void> {
  if (existsSync(p)) throw new Error(`${basename(p)} already exists`)
  mkdirSync(dirname(p), { recursive: true })
  await fsp.writeFile(p, '', 'utf8')
}

export async function createDir(p: string): Promise<void> {
  mkdirSync(p, { recursive: true })
}

export async function rename(a: string, b: string): Promise<void> {
  if (existsSync(b)) throw new Error(`${basename(b)} already exists`)
  await fsp.rename(a, b)
}

/** Deletes permanently (no Recycle Bin), folders with their contents. */
export async function remove(p: string): Promise<void> {
  await fsp.rm(p, { recursive: true, maxRetries: 3 })
}

/** Every file under `dir`, hidden folders included (what "Delete project" would remove). */
export function countFiles(dir: string): number {
  let n = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? countFiles(join(dir, e.name)) : 1
  return n
}

/** Why `target` must not be deleted as a project: a drive root, or a protected folder or one that contains it. */
export function deleteBlockReason(target: string, guarded: string[]): string | null {
  if (!target.trim()) return 'No folder given.'
  const t = normal(target)
  if (t === normal(parse(resolve(target)).root) || /^[a-z]:[\\/]?$/i.test(target.trim())) return 'A whole drive cannot be deleted.'
  const hit = guarded.find((g) => isSameOrInside(g, target))
  return hit ? `It is or contains ${hit}, which Kallos will not delete.` : null
}

export async function deleteProject(dir: string, guarded: string[]): Promise<void> {
  const why = deleteBlockReason(dir, guarded)
  if (why) throw new Error(why)
  if (!statSync(dir).isDirectory()) throw new Error(`${basename(dir)} is not a folder`)
  await remove(dir)
}

/**
 * Grep an installed package's source (e.g. pgfplots.code.tex) for a pattern.
 * Helps the AI agent (and the user) find option names the docs bury.
 */
export async function searchPackageSource(
  info: TexInfo,
  fileOrPackage: string,
  pattern: string,
  maxResults = 60
): Promise<{ files: string[]; hits: PackageSearchHit[] }> {
  const names = /\.\w+$/.test(fileOrPackage)
    ? [fileOrPackage]
    : [`${fileOrPackage}.sty`, `${fileOrPackage}.code.tex`, `${fileOrPackage}.cls`]
  const found: string[] = []
  for (const n of names) {
    const p = await kpsewhich(info, n)
    if (p) found.push(p)
  }
  // For big packages (pgfplots, tikz/pgf) search sibling .code.tex files too.
  const dirs = new Set(found.map((f) => dirname(f)))
  const files = new Set<string>(found)
  for (const d of dirs) {
    try {
      for (const e of readdirSync(d)) if (/\.(sty|tex|cls|def)$/.test(e)) files.add(join(d, e))
    } catch {
      /* ignore */
    }
  }
  let re: RegExp
  try {
    re = new RegExp(pattern, 'i')
  } catch {
    re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  }
  const hits: PackageSearchHit[] = []
  for (const f of files) {
    if (hits.length >= maxResults) break
    let text = ''
    try {
      text = await fsp.readFile(f, 'utf8')
    } catch {
      continue
    }
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length && hits.length < maxResults; i++) {
      if (re.test(lines[i])) hits.push({ file: f, line: i + 1, text: lines[i].trim().slice(0, 240) })
    }
  }
  return { files: [...files], hits }
}

// ------------------------------------------------------------ stat / sniff


function looksBinary(buf: Buffer): boolean {
  if (!buf.length) return false
  // UTF-16 text has NULs but starts with a BOM.
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) return false
  if (buf.includes(0)) return true
  let ctrl = 0
  for (const b of buf) if (b < 9 || (b > 13 && b < 32)) ctrl++
  return ctrl / buf.length > 0.1
}

export async function statPath(p: string): Promise<PathStat> {
  try {
    const st = await fsp.stat(p)
    let binary = false
    if (st.isFile() && st.size > 0) {
      const fh = await fsp.open(p, 'r')
      try {
        const buf = Buffer.alloc(Math.min(8192, st.size))
        await fh.read(buf, 0, buf.length, 0)
        binary = looksBinary(buf)
      } finally {
        await fh.close()
      }
    }
    return { exists: true, isDir: st.isDirectory(), size: st.size, mtimeMs: st.mtimeMs, binary }
  } catch {
    return { exists: false, isDir: false, size: 0, mtimeMs: 0, binary: false }
  }
}

// ------------------------------------------------------------ import (move / copy)



function normal(p: string): string {
  return resolve(p).replace(/[\/]+$/, '').toLowerCase()
}

function isSameOrInside(child: string, parent: string): boolean {
  const c = normal(child)
  const pr = normal(parent)
  return c === pr || c.startsWith(pr + sep)
}

function uniqueName(dir: string, name: string): string {
  const ext = extname(name)
  const stem = ext ? name.slice(0, -ext.length) : name
  for (let i = 2; i < 1000; i++) {
    const cand = join(dir, `${stem} (${i})${ext}`)
    if (!existsSync(cand)) return cand
  }
  return join(dir, `${stem} (${Date.now()})${ext}`)
}

async function moveOne(src: string, dest: string): Promise<void> {
  try {
    await fsp.rename(src, dest)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== 'EXDEV' && code !== 'EPERM') throw e
    // Another drive (or a locked rename): copy, then delete the original.
    await fsp.cp(src, dest, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
    await remove(src)
  }
}

/**
 * Move (or copy) files and folders into `destDir`. Name clashes are resolved by
 * `ask` (replace deletes the existing item permanently first).
 */
export async function importPaths(
  sources: string[],
  destDir: string,
  mode: 'move' | 'copy',
  ask: (name: string, remaining: number) => Promise<{ choice: ConflictChoice; forAll: boolean }>
): Promise<ImportResult> {
  const res: ImportResult = { imported: [], skipped: [], errors: [], cancelled: false }
  mkdirSync(destDir, { recursive: true })
  let standing: ConflictChoice | null = null
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i]
    const name = basename(src)
    try {
      if (!existsSync(src)) throw new Error(`${name} no longer exists`)
      if (isSameOrInside(destDir, src)) throw new Error(`Cannot put "${name}" inside itself`)
      if (normal(dirname(src)) === normal(destDir) && mode === 'move') {
        res.skipped.push(src)
        continue
      }
      let dest = join(destDir, name)
      if (existsSync(dest)) {
        let choice = standing
        if (!choice) {
          const a = await ask(name, sources.length - i - 1)
          choice = a.choice
          if (a.forAll) standing = a.choice
        }
        if (choice === 'cancel') {
          res.cancelled = true
          break
        }
        if (choice === 'skip') {
          res.skipped.push(src)
          continue
        }
        if (choice === 'keep-both') dest = uniqueName(destDir, name)
        else await remove(dest)
      }
      if (mode === 'move') await moveOne(src, dest)
      else await fsp.cp(src, dest, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
      res.imported.push({ from: src, to: dest })
    } catch (e) {
      res.errors.push(`${name}: ${(e as Error).message}`)
    }
  }
  return res
}

// ------------------------------------------------------------ EPS preview

/** Convert an EPS/PS file to a cached PDF with the TeX distribution's epstopdf. */
export async function epsPreview(info: TexInfo, src: string): Promise<string> {
  const st = statSync(src)
  const hash = createHash('sha1').update(`${src}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16)
  const outDir = join(tmpdir(), 'kallos-preview')
  mkdirSync(outDir, { recursive: true })
  const out = join(outDir, `${hash}.pdf`)
  if (existsSync(out)) return out
  if (!info.binDir) throw new Error('No TeX distribution found (epstopdf is needed for EPS previews).')
  const exe = ['epstopdf.exe', 'epstopdf'].map((n) => join(info.binDir!, n)).find((p) => existsSync(p))
  if (!exe) throw new Error('epstopdf was not found in the TeX distribution.')
  const r = await run(exe, [src, `--outfile=${out}`], { cwd: dirname(src), timeoutMs: 60000, env: texEnv(info) })
  if (!existsSync(out)) throw new Error((r.stderr || r.stdout || 'epstopdf failed').trim().split(/\r?\n/).slice(-3).join(' '))
  return out
}

// ------------------------------------------------------------ search in files

export interface SearchHit {
  file: string
  line: number
  col: number
  len: number
  text: string
}

const SEARCH_SKIP = /\.(aux|log|synctex\.gz|synctex|fls|fdb_latexmk|out|toc|bbl|blg|bcf|run\.xml|nav|snm|xdv|lof|lot|idx|ilg|ind|dvi|pdf|png|jpe?g|gif|bmp|webp|tiff?|eps|ps|zip|gz|7z|exe|dll|fmt|ico|svgz|woff2?|ttf|otf|mp4|mp3)$/i

/** Find text in the project's text files (plain or regular expression). */
export async function searchProject(
  root: string,
  query: string,
  opts: { regex?: boolean; caseSensitive?: boolean; wholeWord?: boolean; unsaved?: Record<string, string> },
  max = 2000
): Promise<{ hits: SearchHit[]; truncated: boolean; error?: string }> {
  if (!query) return { hits: [], truncated: false }
  let source = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (opts.wholeWord) source = `(?<![\\w@])${source}(?![\\w@])`
  let re: RegExp
  try {
    re = new RegExp(source, opts.caseSensitive ? 'g' : 'gi')
  } catch (e) {
    return { hits: [], truncated: false, error: (e as Error).message }
  }
  const files: string[] = []
  const walk = (n: FileNode): void => {
    if (n.type === 'file') {
      if (!SEARCH_SKIP.test(n.name)) files.push(n.path)
    } else n.children?.forEach(walk)
  }
  walk(listTree(root))
  const hits: SearchHit[] = []
  for (const f of files) {
    if (hits.length >= max) break
    // Open files with unsaved edits are searched as they are in the editor.
    let text = opts.unsaved?.[f]
    if (typeof text !== 'string') {
      try {
        const st = statSync(f)
        if (st.size > 5_000_000) continue
        const buf = await fsp.readFile(f)
        if (buf.subarray(0, 8000).includes(0)) continue
        text = buf.toString('utf8')
      } catch {
        continue
      }
    }
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length && hits.length < max; i++) {
      re.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = re.exec(lines[i])) && hits.length < max) {
        hits.push({ file: f, line: i + 1, col: m.index + 1, len: Math.max(1, m[0].length), text: lines[i].slice(0, 400) })
        if (!m[0].length) re.lastIndex++
      }
    }
  }
  return { hits, truncated: hits.length >= max }
}
