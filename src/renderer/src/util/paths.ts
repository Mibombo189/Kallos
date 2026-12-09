// Minimal path helpers for the sandboxed renderer (no Node `path`).
// Absolute paths from the main process use the OS separator.

const isWin = navigator.userAgent.includes('Windows')
export const SEP = isWin ? '\\' : '/'

export function norm(p: string): string {
  let s = p.replace(/[\\/]+/g, SEP)
  const parts: string[] = []
  for (const part of s.split(SEP)) {
    if (part === '.' || (part === '' && parts.length > 0)) continue
    if (part === '..' && parts.length > 1) parts.pop()
    else parts.push(part)
  }
  s = parts.join(SEP)
  if (isWin && /^[a-z]:/.test(s)) s = s[0].toUpperCase() + s.slice(1)
  return s || SEP
}

export function join(...parts: string[]): string {
  return norm(parts.filter(Boolean).join(SEP))
}

export function dirname(p: string): string {
  const n = norm(p)
  const i = n.lastIndexOf(SEP)
  return i <= 0 ? n : n.slice(0, i) + (isWin && i === 2 ? SEP : '')
}

export function basename(p: string): string {
  const n = norm(p)
  return n.slice(n.lastIndexOf(SEP) + 1)
}

export function extname(p: string): string {
  const b = basename(p)
  const i = b.lastIndexOf('.')
  return i > 0 ? b.slice(i).toLowerCase() : ''
}

export function stripExt(p: string): string {
  const e = extname(p)
  return e ? p.slice(0, -e.length) : p
}

export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  const x = norm(a)
  const y = norm(b)
  return isWin ? x.toLowerCase() === y.toLowerCase() : x === y
}

export function isInside(child: string, parent: string): boolean {
  const c = norm(child)
  const p = norm(parent)
  const cc = isWin ? c.toLowerCase() : c
  const pp = isWin ? p.toLowerCase() : p
  return cc.startsWith(pp.endsWith(SEP) ? pp : pp + SEP)
}

export function relative(from: string, to: string): string {
  if (isInside(to, from)) return norm(to).slice(norm(from).length).replace(/^[\\/]/, '')
  return norm(to)
}

export function isAbsolute(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('/') || p.startsWith('\\\\')
}

/** Resolve a project-relative path (as used by TeX and the AI agent). */
export function resolveIn(root: string, p: string): string {
  return isAbsolute(p) ? norm(p) : join(root, p)
}

export function key(p: string): string {
  return isWin ? norm(p).toLowerCase() : norm(p)
}
