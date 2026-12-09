import { maskCommentsLight } from '../editor/text'

// Lines inside these are code or data, not LaTeX: kept exactly as they are.
const VERBATIM = /^(verbatim|Verbatim|BVerbatim|lstlisting|minted|comment|filecontents|alltt)\*?$/

/** Nesting change of one (comment-free) line, and how many closers start it. */
function measure(code: string): { net: number; leading: number } {
  const t = code.replace(/\\verb\*?(.).*?\1/g, '').replace(/\\(begin|end)\s*\{document\}/g, '')
  let net = 0
  let bracket = 0 // [ ] are counted only when they open or close a multi-line list
  let lastOpenBracket = -1
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (c === '\\') {
      const env = /^\\(begin|end)\s*\{[^}]*\}/.exec(t.slice(i))
      if (env) {
        net += env[1] === 'begin' ? 1 : -1
        i += env[0].length - 1
      } else if (t[i + 1] === '[') net++, i++
      else if (t[i + 1] === ']') net--, i++
      else i++ // any other escaped character, e.g. \{ \} \\
    } else if (c === '{') net++
    else if (c === '}') net--
    else if (c === '[') bracket++, (lastOpenBracket = i)
    else if (c === ']') bracket--
  }
  if (bracket > 0 && !t.slice(lastOpenBracket + 1).trim()) net++
  if (bracket < 0 && /^\s*\]/.test(t)) net--

  // Closers at the start of the line belong to the outer level: "\end{x}", "}", "]", "\]".
  let leading = 0
  let rest = t.trimStart()
  for (let m: RegExpExecArray | null; (m = /^(\\end\s*\{[^}]*\}|\}|\]|\\\])\s*/.exec(rest)); rest = rest.slice(m[0].length)) leading++
  return { net, leading }
}

/**
 * Re-indent LaTeX: one level per open environment (except document) and per open {…}, \[…\]
 * or multi-line […] list. Only leading whitespace changes; verbatim-like environments are left alone.
 * Returns the new lines (same count as the input).
 */
export function reindentLatex(src: string, unit: string): string[] {
  const lines = src.split(/\r?\n/)
  const out: string[] = []
  let depth = 0
  let verbatim: string | null = null
  for (const line of lines) {
    if (verbatim) {
      if (new RegExp(`\\\\end\\s*\\{${verbatim.replace(/\*/g, '\\*')}\\}`).test(line)) {
        verbatim = null
        depth = Math.max(0, depth - 1)
        out.push(unit.repeat(depth) + line.trimStart())
      } else out.push(line)
      continue
    }
    const code = maskCommentsLight(line)
    const { net, leading } = measure(code)
    const body = line.trim()
    out.push(body ? unit.repeat(Math.max(0, depth - leading)) + line.trimStart() : '')
    depth = Math.max(0, depth + net)
    const v = /\\begin\s*\{([^}]+)\}/.exec(code)
    if (v && VERBATIM.test(v[1]) && !new RegExp(`\\\\end\\s*\\{${v[1].replace(/\*/g, '\\*')}\\}`).test(code)) verbatim = v[1]
  }
  return out
}
