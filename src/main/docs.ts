// Package manuals as a local keyword index (completion fallback and hover docs).
//
//   package name -> its .sty/.cls (kpsewhich) -> the TeX Directory Structure twin
//   <root>/doc/<format>/<folder>/*.pdf -> pdftotext (from the TeX distribution)
//   -> page-tagged chunks cached as JSON in userData -> BM25 index in memory.
//
// Every package is treated the same way; a package without an installed manual
// (MiKTeX often skips docs) or a system without pdftotext simply yields nothing.
// Converting runs in the background once per manual: callers never wait for it.

import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import type { DocHit, DocKey, TexInfo } from '@shared/types'
import { log } from './log'
import { kpseArgs, run, texEnv } from './tex'

interface Chunk {
  page: number
  text: string
}

interface Manual {
  pdf: string
  mtime: number
  chunks: Chunk[]
}

interface Index {
  pkg: string
  manual: Manual
  tfs: Map<string, number>[]
  df: Map<string, number>
  lens: number[]
  avg: number
}

const MAX_PDF = 40 * 1024 * 1024
const CHUNK = 700
const dir = (): string => join(app.getPath('userData'), 'docs')

/** Lower-case words, backslashes dropped: "\psfractal" and "psfractal" are one token. */
export function tokens(s: string): string[] {
  return s.toLowerCase().match(/[a-z][a-z0-9@]*/g) ?? []
}

/** Page-tagged chunks of about CHUNK characters, cut at blank lines (pdftotext ends pages with \f). */
export function chunkText(text: string): Chunk[] {
  const out: Chunk[] = []
  text.replace(/\r/g, '').split('\f').forEach((page, i) => {
    let cur = ''
    for (const para of page.split(/\n\s*\n/)) {
      const p = para.replace(/[ \t]+/g, ' ').trim()
      if (!p) continue
      if (cur && cur.length + p.length > CHUNK) {
        out.push({ page: i + 1, text: cur })
        cur = ''
      }
      cur += (cur ? '\n\n' : '') + p
    }
    if (cur) out.push({ page: i + 1, text: cur })
  })
  return out
}

export function buildIndex(pkg: string, manual: Manual): Index {
  const df = new Map<string, number>()
  const tfs = manual.chunks.map((c) => {
    const tf = new Map<string, number>()
    for (const t of tokens(c.text)) tf.set(t, (tf.get(t) ?? 0) + 1)
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1)
    return tf
  })
  const lens = tfs.map((tf) => [...tf.values()].reduce((a, b) => a + b, 0))
  return { pkg, manual, tfs, df, lens, avg: lens.reduce((a, b) => a + b, 0) / Math.max(1, lens.length) }
}

/** Okapi BM25 over the chunks of one manual. */
export function bm25(ix: Index, query: string[], k1 = 1.2, b = 0.75): { i: number; score: number }[] {
  const n = ix.tfs.length
  const out: { i: number; score: number }[] = []
  ix.tfs.forEach((tf, i) => {
    let s = 0
    for (const q of query) {
      const f = tf.get(q)
      if (!f) continue
      const d = ix.df.get(q) ?? 0
      s += Math.log(1 + (n - d + 0.5) / (d + 0.5)) * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * ix.lens[i]) / ix.avg)))
    }
    if (s > 0) out.push({ i, score: s })
  })
  return out.sort((a, b) => b.score - a.score)
}

// ------------------------------------------------------------------ finding and converting manuals

const manualPaths = new Map<string, Promise<string[]>>()
const indexes = new Map<string, Index | null>()
const pending = new Map<string, Promise<void>>()

/** PDFs next to a package source in the doc tree: <root>/doc/<any format>/<folder>/, the package's own name first. */
export function pdfsNear(src: string, pkg: string): string[] {
  const m = /^(.*)[\\/]tex[\\/][^\\/]+[\\/](.+)$/.exec(dirname(src))
  if (!m) return []
  const [, root, rel] = m
  const docRoot = join(root, 'doc')
  let formats: string[] = []
  try {
    formats = readdirSync(docRoot)
  } catch {
    return []
  }
  const pdfs: string[] = []
  for (const f of formats) {
    for (const folder of new Set([rel, basename(rel), pkg])) {
      const d = join(docRoot, f, folder)
      try {
        for (const n of readdirSync(d)) if (/\.pdf$/i.test(n)) pdfs.push(join(d, n))
      } catch {
        /* not there */
      }
    }
  }
  const stem = (p: string): string => basename(p).toLowerCase().replace(/\.pdf$/, '')
  const own = (p: string): number => (stem(p) === pkg ? 0 : stem(p).startsWith(pkg) ? 1 : 2)
  return [...new Set(pdfs)].sort((a, b) => own(a) - own(b)).slice(0, 2)
}

/** Find the manuals of packages not looked up yet, with one kpsewhich call for all of them. */
function locate(info: TexInfo, pkgs: string[]): void {
  const want = pkgs.filter((p) => !manualPaths.has(p))
  if (!want.length) return
  const tool = info.tools.kpsewhich
  const job = tool
    ? run(tool, kpseArgs(info, want.flatMap((p) => [`${p}.sty`, `${p}.cls`])), { env: texEnv(info), timeoutMs: 30000 }).then((r) => {
        const found = new Map<string, string>()
        for (const line of r.stdout.split(/\r?\n/)) {
          const p = line.trim()
          const s = basename(p).toLowerCase().replace(/\.(sty|cls)$/, '')
          if (p && !found.has(s) && existsSync(p)) found.set(s, p)
        }
        return found
      })
    : Promise.resolve(new Map<string, string>())
  for (const p of want) {
    manualPaths.set(
      p,
      job.then((found) => (found.has(p.toLowerCase()) ? pdfsNear(found.get(p.toLowerCase())!, p.toLowerCase()) : [])).catch(() => [])
    )
  }
}

function cacheFile(pdf: string): string {
  return join(dir(), pdf.replace(/[^A-Za-z0-9.-]+/g, '_').slice(-150) + '.json')
}

async function convert(info: TexInfo, pdf: string): Promise<Manual | null> {
  let st
  try {
    st = statSync(pdf)
  } catch {
    return null
  }
  if (st.size > MAX_PDF) return null
  try {
    const m = JSON.parse(readFileSync(cacheFile(pdf), 'utf8')) as Manual
    if (m.mtime === st.mtimeMs) return m
  } catch {
    /* not cached yet */
  }
  const tool = info.binDir ? join(info.binDir, process.platform === 'win32' ? 'pdftotext.exe' : 'pdftotext') : null
  if (!tool || !existsSync(tool)) return null
  const r = await run(tool, ['-q', '-enc', 'UTF-8', pdf, '-'], { env: texEnv(info), timeoutMs: 180000 })
  if (r.code !== 0 || !r.stdout) {
    log('warn', 'pdftotext failed', { pdf, stderr: r.stderr.slice(0, 200) })
    return null
  }
  const manual: Manual = { pdf, mtime: st.mtimeMs, chunks: chunkText(r.stdout) }
  try {
    mkdirSync(dir(), { recursive: true })
    writeFileSync(cacheFile(pdf), JSON.stringify(manual))
  } catch {
    /* cache is optional */
  }
  return manual
}

/** Indexes of a package's manuals that are ready now; starts converting the others in the background. */
async function ready(info: TexInfo, pkg: string): Promise<Index[]> {
  const out: Index[] = []
  for (const pdf of (await manualPaths.get(pkg)) ?? []) {
    const ix = indexes.get(pdf)
    if (ix) out.push(ix)
    else if (ix === undefined && !pending.has(pdf)) {
      pending.set(
        pdf,
        convert(info, pdf)
          .then((m) => void indexes.set(pdf, m && m.chunks.length ? buildIndex(pkg, m) : null))
          .catch(() => void indexes.set(pdf, null))
          .finally(() => pending.delete(pdf))
      )
    }
  }
  return out
}

/** Forget what was found (a package was installed). */
export function invalidateDocs(): void {
  manualPaths.clear()
}

// ------------------------------------------------------------------ queries

/** The best manual passages for a query across the given packages. */
export async function docSearch(info: TexInfo, packages: string[], query: string, max = 3): Promise<DocHit[]> {
  const q = [...new Set(tokens(query))]
  if (!q.length) return []
  const hits: DocHit[] = []
  locate(info, packages.slice(0, 40))
  for (const pkg of packages.slice(0, 40)) {
    for (const ix of await ready(info, pkg)) {
      for (const { i, score } of bm25(ix, q).slice(0, max)) {
        const c = ix.manual.chunks[i]
        hits.push({ pkg, pdf: ix.manual.pdf, page: c.page, text: c.text, score })
      }
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, max)
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Keys used with a target in the manuals' examples: "\psfractal[type=Julia, dIter=30]"
 * or "\begin{tikzcd}[column sep=small]" -> type (Julia), dIter (30), column sep (small).
 */
export function exampleKeys(chunks: Chunk[], target: string, pkg: string): DocKey[] {
  const re = new RegExp(esc(target) + '\\*?\\s*\\[([^\\]]{1,300})\\]', 'g')
  const keys = new Map<string, DocKey>()
  for (const c of chunks) {
    if (!c.text.includes(target)) continue
    for (const m of c.text.matchAll(re)) {
      for (const item of m[1].split(',')) {
        const eq = item.indexOf('=')
        const key = (eq >= 0 ? item.slice(0, eq) : item).replace(/\s+/g, ' ').trim()
        if (!/^[A-Za-z][\w -]{0,40}$/.test(key)) continue
        const k = keys.get(key) ?? { key, values: [], count: 0, example: m[0].replace(/\s+/g, ' ').slice(0, 160), pkg }
        k.count++
        const v = eq >= 0 ? item.slice(eq + 1).trim() : ''
        if (v && v.length < 40 && !k.values.includes(v)) k.values.push(v)
        keys.set(key, k)
      }
    }
  }
  return [...keys.values()].sort((a, b) => b.count - a.count)
}

export async function docKeys(info: TexInfo, packages: string[], target: string): Promise<DocKey[]> {
  const out = new Map<string, DocKey>()
  locate(info, packages.slice(0, 40))
  for (const pkg of packages.slice(0, 40)) {
    for (const ix of await ready(info, pkg)) {
      for (const k of exampleKeys(ix.manual.chunks, target, pkg)) if (!out.has(k.key)) out.set(k.key, k)
    }
  }
  return [...out.values()]
}
