// Finds the formula around the cursor and turns it into something KaTeX can
// render, for the live math preview bubble.

export interface MathRegion {
  /** Offsets of the formula body (inside the delimiters). */
  start: number
  end: number
  body: string
  display: boolean
  /** Environment name for \begin{...} math, else null. */
  env: string | null
}

const MATH_ENVS = /^(equation|align|alignat|gather|multline|flalign|eqnarray|displaymath|math|dmath|dgroup|darray|subequations)\*?$/

function isEscaped(t: string, i: number): boolean {
  let n = 0
  for (let j = i - 1; j >= 0 && t[j] === '\\'; j--) n++
  return n % 2 === 1
}

/** Blank out comments (keeps offsets). */
function mask(t: string): string {
  return t.replace(/(^|[^\\])(%.*)$/gm, (_m, a: string, c: string) => a + ' '.repeat(c.length))
}

/** The formula containing `offset`, or null when the cursor is not in math. */
export function mathAt(text: string, offset: number): MathRegion | null {
  const base = Math.max(0, offset - 20000)
  const t = mask(text.slice(base, Math.min(text.length, offset + 20000)))
  const o = offset - base
  const cands: MathRegion[] = []

  // \begin{env} ... \end{env}
  const stack: { name: string; bodyStart: number }[] = []
  for (const m of t.slice(0, o).matchAll(/\\(begin|end)\s*\{([^}]+)\}(\{[^}]*\})?/g)) {
    const name = m[2].trim()
    if (m[1] === 'begin') {
      // A following {...} stays in the body (alignat{n} reads it back in katexSource).
      stack.push({ name, bodyStart: m.index! + m[0].length - (m[3] ? m[3].length : 0) })
    } else {
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].name === name) {
          stack.length = k
          break
        }
      }
    }
  }
  for (let k = stack.length - 1; k >= 0; k--) {
    const e = stack[k]
    if (!MATH_ENVS.test(e.name) || e.name === 'subequations') continue
    const close = t.indexOf(`\\end{${e.name}}`, o)
    const para = t.slice(o).search(/\n[ \t]*\n/)
    const end = close >= 0 ? close : para >= 0 ? o + para : t.length
    cands.push({ start: e.bodyStart, end, body: t.slice(e.bodyStart, end), display: !/^math$/.test(e.name), env: e.name })
    break
  }

  // \[ ... \] and \( ... \)
  for (const [open, close, display] of [
    ['\\[', '\\]', true],
    ['\\(', '\\)', false]
  ] as const) {
    let i = t.lastIndexOf(open, o - 1)
    while (i >= 0 && isEscaped(t, i)) i = t.lastIndexOf(open, i - 1)
    if (i < 0) continue
    const closedBefore = t.indexOf(close, i + 2)
    if (closedBefore >= 0 && closedBefore + 2 <= o) continue
    const end = closedBefore >= 0 ? closedBefore : t.length
    cands.push({ start: i + 2, end, body: t.slice(i + 2, end), display, env: null })
  }

  // $ ... $ and $$ ... $$ within the paragraph
  const paraStart = (() => {
    const m = [...t.slice(0, o).matchAll(/\n[ \t]*\n/g)].pop()
    return m ? m.index! + m[0].length : 0
  })()
  let state: 'inline' | 'display' | null = null
  let openAt = -1
  for (let i = paraStart; i < o; i++) {
    const c = t[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c !== '$') continue
    if (t[i + 1] === '$') {
      if (state === 'display') state = null
      else if (state === null) {
        state = 'display'
        openAt = i + 2
      }
      i++
    } else if (state !== 'display') {
      if (state === 'inline') state = null
      else {
        state = 'inline'
        openAt = i + 1
      }
    }
  }
  if (state) {
    const rest = t.slice(o)
    const paraEnd = rest.search(/\n[ \t]*\n/)
    const limit = paraEnd >= 0 ? o + paraEnd : t.length
    let end = -1
    for (let i = o; i < limit; i++) {
      if (t[i] === '\\') {
        i++
        continue
      }
      if (t[i] === '$') {
        end = i
        break
      }
    }
    if (end < 0) end = limit
    cands.push({ start: openAt, end, body: t.slice(openAt, end), display: state === 'display', env: null })
  }

  if (!cands.length) return null
  // Innermost: the opener closest to the cursor.
  const best = cands.reduce((a, b) => (b.start > a.start ? b : a))
  return { ...best, start: best.start + base, end: best.end + base }
}

const ALIGNED: Record<string, string> = {
  align: 'aligned',
  flalign: 'aligned',
  eqnarray: 'aligned',
  alignat: 'alignedat',
  gather: 'gathered',
  multline: 'gathered',
  dmath: '',
  equation: '',
  displaymath: '',
  math: ''
}

/** Formula source for KaTeX: environment mapped to its KaTeX equivalent, labels dropped, braces closed. */
export function katexSource(r: MathRegion): string {
  let body = r.body
    .replace(/\\(label|intertext|shortintertext)\s*\{[^{}]*\}/g, '')
    .replace(/\\(nonumber|notag)\b/g, '')
  // Close what is still open while typing (\frac{a}{ -> \frac{a}{}).
  let depth = 0
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') {
      i++
      continue
    }
    if (body[i] === '{') depth++
    else if (body[i] === '}') depth = Math.max(0, depth - 1)
  }
  body = body.replace(/\\[A-Za-z]*$/, (m) => (m.length > 1 ? m : '')) + '}'.repeat(depth)
  // \left without \right yet
  const lefts = (body.match(/\\left\b/g) ?? []).length - (body.match(/\\right\b/g) ?? []).length
  if (lefts > 0) body += '\\right.'.repeat(lefts)
  if (r.env) {
    const name = r.env.replace(/\*$/, '')
    const target = ALIGNED[name]
    if (target === 'alignedat') {
      const n = /^\s*\{(\d+)\}/.exec(body)
      return `\\begin{alignedat}{${n?.[1] ?? 2}}${n ? body.slice(n[0].length) : body}\\end{alignedat}`
    }
    if (target) return `\\begin{${target}}${body}\\end{${target}}`
  }
  return body
}

/** Simple macros from the document (\newcommand{\R}{\mathbb{R}}, \DeclareMathOperator) for KaTeX. */
export function katexMacros(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of text.matchAll(/\\(?:re)?newcommand\*?\s*\{?\s*(\\[A-Za-z]+)\s*\}?\s*(?:\[\d\])?\s*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g)) out[m[1]] = m[2]
  for (const m of text.matchAll(/\\DeclareMathOperator(\*?)\s*\{?\s*(\\[A-Za-z]+)\s*\}?\s*\{([^{}]*)\}/g)) out[m[2]] = `\\operatorname${m[1]}{${m[3]}}`
  return out
}
