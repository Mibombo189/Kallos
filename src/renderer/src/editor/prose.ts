// Which words of a LaTeX source are prose (for spell check). Pure: what each command argument and
// environment holds comes from the caller (the completion files), so no command names live here.

export interface ProseRules {
  /** Is brace argument `index` (0-based, brace arguments only) of `cmd` prose? `\begin{env}` args use cmd "\begin{env}". */
  argIsProse(cmd: string, index: number): boolean
  envKind(env: string): 'math' | 'verbatim' | 'text'
  /** Commands whose argument is delimited by any character and taken literally ("\verb|x|"). */
  inlineVerbatim(cmd: string): boolean
}

export interface ProseWord {
  word: string
  start: number
}

interface Frame {
  close: string
  prose: boolean
  /** Command whose brace argument this is, and its index. */
  cmd?: string
  index?: number
  env?: string
}

const LETTER = /[\p{L}]/u

/**
 * Prose words whose start lies in [from, to). The scan always starts at 0 so a range
 * that begins inside math or a verbatim block knows it.
 */
export function proseWords(text: string, rules: ProseRules, from = 0, to = text.length): ProseWord[] {
  const out: ProseWord[] = []
  const stack: Frame[] = [{ close: '', prose: true }]
  const top = (): Frame => stack[stack.length - 1]
  // The command whose next brace group is an argument, and where its last part ended.
  let pending: { cmd: string; index: number; at: number } | null = null
  let i = 0
  const n = Math.min(text.length, to)
  const skipTo = (needle: string, start: number): number => {
    const j = text.indexOf(needle, start)
    return j < 0 ? text.length : j + needle.length
  }
  while (i < n) {
    const c = text[i]
    // An argument follows its command after spaces only (one line break allowed).
    if (pending && c !== '{' && c !== '[' && !(/\s/.test(c) && !/\n\s*\n/.test(text.slice(pending.at, i + 1)))) pending = null
    if (c === '%') {
      i = skipTo('\n', i)
      continue
    }
    const f = top()
    if (f.close && text.startsWith(f.close, i)) {
      i += f.close.length
      stack.pop()
      if (f.cmd !== undefined && f.index !== undefined && f.close === '}') pending = { cmd: f.cmd, index: f.index + 1, at: i }
      else if (f.close === ']' && f.cmd !== undefined) pending = { cmd: f.cmd, index: f.index ?? 0, at: i }
      continue
    }
    if (c === '\\') {
      const m = /^\\([A-Za-z@]+\*?|.)/.exec(text.slice(i, i + 80))
      if (!m) {
        i++
        continue
      }
      const name = '\\' + m[1]
      i += m[0].length
      if (name === '\\(' || name === '\\[') {
        stack.push({ close: name === '\\(' ? '\\)' : '\\]', prose: false })
        continue
      }
      if (name === '\\begin' || name === '\\end') {
        const em = /^\s*\{([^{}]*)\}/.exec(text.slice(i, i + 200))
        if (!em) continue
        const env = em[1].trim()
        i += em[0].length
        if (name === '\\end') {
          const k = stack.map((s) => s.env).lastIndexOf(env)
          if (k > 0) stack.length = k
          continue
        }
        const kind = rules.envKind(env)
        if (kind === 'verbatim') {
          i = skipTo(`\\end{${env}}`, i)
          continue
        }
        stack.push({ close: '', prose: kind === 'text' && top().prose, env })
        if (kind === 'math') top().close = `\\end{${env}}`
        pending = { cmd: `\\begin{${env}}`, index: 0, at: i }
        continue
      }
      if (/^\\[A-Za-z@]/.test(name) && rules.inlineVerbatim(name)) {
        const d = text[i]
        if (d) i = d === '{' ? skipTo('}', i + 1) : skipTo(d, i + 1)
        continue
      }
      if (/^\\[A-Za-z@]/.test(name)) pending = { cmd: name, index: 0, at: i }
      continue
    }
    if (c === '$') {
      const dd = text.startsWith('$$', i)
      stack.push({ close: dd ? '$$' : '$', prose: false })
      i += dd ? 2 : 1
      continue
    }
    if (c === '{') {
      if (pending) stack.push({ close: '}', prose: f.prose && rules.argIsProse(pending.cmd, pending.index), cmd: pending.cmd, index: pending.index })
      else stack.push({ close: '}', prose: f.prose })
      pending = null
      i++
      continue
    }
    if (c === '[' && pending) {
      stack.push({ close: ']', prose: false, cmd: pending.cmd, index: pending.index })
      pending = null
      i++
      continue
    }
    if (f.prose && LETTER.test(c)) {
      let j = i
      while (j < text.length && (LETTER.test(text[j]) || ((text[j] === "'" || text[j] === '’') && LETTER.test(text[j + 1] ?? '')))) j++
      const digit = /[0-9_]/.test(text[j] ?? '') || /[0-9_]/.test(text[i - 1] ?? '')
      if (!digit && j - i >= 2 && i >= from) out.push({ word: text.slice(i, j), start: i })
      i = j
      continue
    }
    i++
  }
  return out
}
