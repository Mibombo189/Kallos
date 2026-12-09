import { isAbsolute, join, relative, resolve } from 'path'
import type { SyncTexForwardResult, SyncTexInverseResult, TexInfo } from '@shared/types'
import { run, texEnv } from './tex'

function parseRecords(out: string): Record<string, string>[] {
  const recs: Record<string, string>[] = []
  let cur: Record<string, string> | null = null
  for (const line of out.split(/\r?\n/)) {
    const m = /^(\w+):(.*)$/.exec(line)
    if (!m) continue
    const [, k, v] = m
    if (k === 'Output' || (k === 'Page' && cur && 'Page' in cur) || (k === 'Input' && cur && 'Input' in cur)) {
      if (cur) recs.push(cur)
      cur = {}
    }
    cur ??= {}
    cur[k] = v.trim()
  }
  if (cur) recs.push(cur)
  return recs.filter((r) => 'Page' in r || 'Input' in r)
}

/**
 * Source -> PDF. `source` is the real project file. When the PDF is a
 * tolerant-mode recovery build, `recoveryDir`/`projectDir` remap paths.
 */
export async function forward(
  info: TexInfo,
  pdf: string,
  source: string,
  line: number,
  column: number,
  map?: { recoveryDir: string; projectDir: string }
): Promise<SyncTexForwardResult[]> {
  if (!info.tools.synctex) return []
  let src = source
  if (map) {
    const rel = relative(map.projectDir, source)
    const shadow = join(map.recoveryDir, rel)
    // Shadowed files live in the recovery dir; others are referenced in place.
    const { existsSync } = await import('fs')
    if (existsSync(shadow)) src = shadow
  }
  const r = await run(info.tools.synctex, ['view', '-i', `${line}:${Math.max(column, 0)}:${src}`, '-o', pdf], {
    env: texEnv(info)
  })
  return parseRecords(r.stdout)
    .filter((x) => x.Page)
    .map((x) => ({
      page: Number(x.Page),
      x: Number(x.x),
      y: Number(x.y),
      h: Number(x.h),
      v: Number(x.v),
      width: Number(x.W),
      height: Number(x.H)
    }))
}

/** PDF -> source. x/y in PDF points from the page's top-left corner. */
export async function inverse(
  info: TexInfo,
  pdf: string,
  page: number,
  x: number,
  y: number,
  map?: { recoveryDir: string; projectDir: string }
): Promise<SyncTexInverseResult | null> {
  if (!info.tools.synctex) return null
  const r = await run(info.tools.synctex, ['edit', '-o', `${page}:${x.toFixed(2)}:${y.toFixed(2)}:${pdf}`], {
    env: texEnv(info)
  })
  const rec = parseRecords(r.stdout).find((x) => x.Input)
  if (!rec) return null
  let file = rec.Input
  // synctex may report "dir/./file.tex"
  file = resolve(isAbsolute(file) ? file : join(pdf, '..', file))
  if (map) {
    const rel = relative(map.recoveryDir, file)
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) file = join(map.projectDir, rel)
  }
  return { file, line: Math.max(1, Number(rec.Line) || 1), column: Math.max(0, Number(rec.Column) || 0) }
}
