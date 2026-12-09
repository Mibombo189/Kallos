// Smart "$": pair it when starting inline math, but just type (or step over)
// the closing "$" when an inline math formula is already open.

/** Math mode opened by dollars at the end of `before` (within the current paragraph). */
export function dollarMathState(before: string): 'inline' | 'display' | null {
  // Inline math cannot span a paragraph break.
  const para = before.search(/\n[ \t]*\n(?![\s\S]*\n[ \t]*\n)/)
  const s = (para >= 0 ? before.slice(para) : before).slice(-8000)
  let state: 'inline' | 'display' | null = null
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') {
      i++ // \$ and \\ do not count
      continue
    }
    if (c === '%') {
      const nl = s.indexOf('\n', i)
      if (nl < 0) break
      i = nl
      continue
    }
    if (c !== '$') continue
    if (s[i + 1] === '$') {
      state = state === 'display' ? null : state === null ? 'display' : null
      i++
    } else if (state !== 'display') state = state === 'inline' ? null : 'inline'
  }
  return state
}

export type DollarAction = { kind: 'default' } | { kind: 'skip' } | { kind: 'pair' }

/**
 * What typing "$" should do. `lineBefore`/`next` are the text before the cursor
 * on its line and the character after it; `before` is the document text before the cursor.
 */
export function dollarAction(before: string, lineBefore: string, next: string): DollarAction {
  // Escaped (\$) or inside a comment: a plain dollar.
  if (/(^|[^\\])(\\\\)*\\$/.test(lineBefore)) return { kind: 'default' }
  if (/(^|[^\\])%/.test(lineBefore.replace(/\\\\/g, ''))) return { kind: 'default' }
  const state = dollarMathState(before)
  if (state) return next === '$' ? { kind: 'skip' } : { kind: 'default' }
  // Starting math: pair only before whitespace/punctuation, like other auto-closing pairs.
  if (next && /[\w\\]/.test(next)) return { kind: 'default' }
  return { kind: 'pair' }
}
