// Error-tolerant ("run even with errors") support.
//
// When a build dies with a fatal error (or produces no PDF), Kallos builds a
// *shadow copy* of the affected files in which the block that contains the
// error (a tikzpicture, an align, a tabular, an unclosed environment, ...)
// is replaced by a visible placeholder box. Every removed newline is kept, so
// line numbers in the shadow files are identical to the originals; that keeps
// SyncTeX and error locations valid for the real files.

export interface EnvBlock {
  env: string
  begin: number // offset of "\begin"
  beginLine: number // 1-based
  /** Offset just after "\end{env}", or the cut-off offset for unclosed blocks. */
  end: number
  endLine: number
  closed: boolean
  depth: number
}

export interface StubPlan {
  start: number
  end: number
  startLine: number
  endLine: number
  env: string | null
  reason: string
  /** 'box' = placeholder box, 'comment' = comment the line out, 'append' = add text at end. */
  kind: 'box' | 'comment' | 'append'
  appendText?: string
}

const VERBATIM_ENVS = new Set(['verbatim', 'verbatim*', 'Verbatim', 'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*', 'luacode', 'luacode*'])

export const GRAPHICS_ENVS = new Set([
  'tikzpicture',
  'circuitikz',
  'pgfpicture',
  'tikzcd',
  'forest',
  'pgfonlayer',
  'pspicture',
  'picture'
])

export const MATH_TABLE_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*', 'gather', 'gather*',
  'multline', 'multline*', 'flalign', 'flalign*', 'eqnarray', 'eqnarray*', 'displaymath', 'math',
  'tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'tblr', 'longtblr', 'array', 'tabu',
  'subequations', 'dmath', 'dgroup', 'IEEEeqnarray', 'chemfig'
])

/** Copy of `text` with comments blanked out (same length, newlines kept). */
export function maskComments(text: string): string {
  const out = text.split('')
  let i = 0
  while (i < text.length) {
    if (text[i] === '%') {
      // Count preceding backslashes: odd => escaped.
      let b = 0
      for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) b++
      if (b % 2 === 0) {
        while (i < text.length && text[i] !== '\n') {
          out[i] = ' '
          i++
        }
        continue
      }
    }
    i++
  }
  return out.join('')
}

export function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  return starts
}

export function lineOf(starts: number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

export function scanEnvs(text: string): EnvBlock[] {
  const masked = maskComments(text)
  const starts = lineStarts(text)
  const re = /\\(begin|end)\s*\{([^}\s]+)\}/g
  const stack: EnvBlock[] = []
  const blocks: EnvBlock[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(masked))) {
    const [, kind, env] = m
    if (kind === 'begin') {
      const b: EnvBlock = {
        env,
        begin: m.index,
        beginLine: lineOf(starts, m.index),
        end: text.length,
        endLine: starts.length,
        closed: false,
        depth: stack.length
      }
      stack.push(b)
      blocks.push(b)
      if (VERBATIM_ENVS.has(env)) {
        const endRe = new RegExp(`\\\\end\\s*\\{${env.replace(/[*]/g, '\\*')}\\}`, 'g')
        endRe.lastIndex = re.lastIndex
        const em = endRe.exec(masked)
        if (em) {
          b.end = em.index + em[0].length
          b.endLine = lineOf(starts, em.index)
          b.closed = true
          stack.pop()
          re.lastIndex = b.end
        }
      }
    } else {
      const idx = findLastIndex(stack, (s) => s.env === env)
      if (idx === -1) continue // stray \end
      // Everything above idx is unclosed; cut them off at this \end.
      for (let k = stack.length - 1; k > idx; k--) {
        stack[k].end = m.index
        stack[k].endLine = lineOf(starts, m.index)
        stack[k].closed = false
      }
      const b = stack[idx]
      b.end = m.index + m[0].length
      b.endLine = lineOf(starts, m.index)
      b.closed = true
      stack.length = idx
    }
  }
  return blocks
}

function findLastIndex<T>(arr: T[], pred: (x: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i])) return i
  return -1
}

/** Brace balance of masked text, ignoring escaped braces. */
export function braceBalance(masked: string): number {
  let bal = 0
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i]
    if (c !== '{' && c !== '}') continue
    let b = 0
    for (let j = i - 1; j >= 0 && masked[j] === '\\'; j--) b++
    if (b % 2 === 1) continue
    bal += c === '{' ? 1 : -1
  }
  return bal
}

const BOUNDARY_LINE =
  /^\s*\\(?:end\s*\{(?:document|figure\*?|table\*?|center|frame|minipage|subfigure)\}|(?:sub)*section\*?[[{]|chapter\*?[[{]|part\*?[[{]|paragraph\*?[[{]|begin\s*\{(?:figure|table|equation|align|gather|itemize|enumerate|description|center|frame|tikzpicture|circuitikz)\*?\}|caption[[{]|bibliography|printbibliography|appendix)/

const TIKZ_LIKE = /^\s*(\\(draw|node|path|fill|filldraw|shade|clip|coordinate|foreach|pic|matrix|addplot|begin\{(scope|axis)|end\{(scope|axis))|[-(.\d]|to\b|--)/

/** For an unclosed graphics/math block, guess where its content really ends. */
export function unclosedBoundary(text: string, block: EnvBlock): number {
  const starts = lineStarts(text)
  const lines = text.split('\n')
  const first = block.beginLine // 1-based; content starts on following line
  for (let ln = first + 1; ln <= lines.length; ln++) {
    const off = starts[ln - 1]
    if (off >= block.end) return block.end
    const l = lines[ln - 1]
    if (BOUNDARY_LINE.test(l)) return off
    if (l.trim() === '') {
      // Blank line followed by prose (not TikZ code) ends the broken picture.
      let k = ln + 1
      while (k <= lines.length && lines[k - 1].trim() === '') k++
      const next = lines[k - 1] ?? ''
      if (next && !TIKZ_LIKE.test(next) && /^\s*[A-Za-z\\]/.test(next) && !/^\s*\\(draw|node|path|fill)/.test(next)) {
        return off
      }
    }
  }
  return block.end
}

function placeholder(env: string | null, startLine: number, endLine: number, reason: string): string {
  const what = env ? `\\detokenize{${env}}` : 'block'
  const lines = startLine === endLine ? `line ${startLine}` : `lines ${startLine}--${endLine}`
  const why = reason.replace(/[\\{}$&#^_%~]/g, ' ').slice(0, 90)
  return (
    `\\fbox{\\parbox{0.9\\linewidth}{\\centering\\ttfamily\\footnotesize ` +
    `[Kallos] ${what} (${lines}) skipped: \\detokenize{${why}}}}`
  )
}

/** Apply one plan to text, preserving line count. */
export function applyStub(text: string, plan: StubPlan): string {
  if (plan.kind === 'append') return text + (plan.appendText ?? '')
  const removed = text.slice(plan.start, plan.end)
  const newlines = (removed.match(/\n/g) ?? []).length
  if (plan.kind === 'comment') {
    return text.slice(0, plan.start) + '%[Kallos skipped] ' + removed.replace(/\n/g, '\n%') + text.slice(plan.end)
  }
  const box = placeholder(plan.env, plan.startLine, plan.endLine, plan.reason)
  // Each removed newline becomes "%\n" so no paragraph breaks or line shifts appear.
  return text.slice(0, plan.start) + box + '%\n'.repeat(newlines) + text.slice(plan.end)
}

/**
 * Find the source line where a runaway argument starts. TeX prints the
 * tokenised text ("{bold text \par More text..."); match it whitespace-insensitively.
 */
export function locateRunaway(text: string, runaway: string): number | null {
  const cleaned = runaway
    .replace(/\\ETC\.\s*$/, '')
    .replace(/\\par\b/g, '')
    .replace(/\s+/g, '')
  const tries = [30, 18, 10]
  const masked = maskComments(text)
  const starts = lineStarts(text)
  for (const n of tries) {
    const sig = cleaned.slice(0, n)
    if (sig.length < 4) continue
    const pattern = sig
      .split('')
      .map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('\\s*')
    const m = new RegExp(pattern).exec(masked)
    if (m) return lineOf(starts, m.index)
  }
  return null
}

function overlaps(plan: { startLine: number; endLine: number }, done: { startLine: number; endLine: number }[]): boolean {
  return done.some((d) => plan.startLine <= d.endLine && d.startLine <= plan.endLine)
}

/**
 * Choose what to stub for an error at `errorLine`.
 * `done` holds regions already stubbed in this file (avoid loops).
 */
export function planStub(
  text: string,
  errorLine: number | null,
  reason: string,
  done: { startLine: number; endLine: number }[]
): StubPlan | null {
  const blocks = scanEnvs(text)
  const masked = maskComments(text)
  const starts = lineStarts(text)
  const docBlock = blocks.find((b) => b.env === 'document')
  const inPreamble = (ln: number): boolean => !!docBlock && ln < docBlock.beginLine

  const mk = (b: EnvBlock, kindReason: string): StubPlan => {
    const end = b.closed ? b.end : unclosedBoundary(text, b)
    return {
      start: b.begin,
      end,
      startLine: b.beginLine,
      endLine: lineOf(starts, Math.max(b.begin, end - 1)),
      env: b.env,
      reason: kindReason,
      kind: 'box'
    }
  }

  if (errorLine !== null) {
    const containing = blocks.filter(
      (b) => b.env !== 'document' && b.beginLine <= errorLine && errorLine <= b.endLine
    )
    // Outermost graphics env, then outermost math/table env.
    const g = containing.filter((b) => GRAPHICS_ENVS.has(b.env)).sort((a, b) => a.depth - b.depth)[0]
    const mt = containing.filter((b) => MATH_TABLE_ENVS.has(b.env)).sort((a, b) => a.depth - b.depth)[0]
    for (const cand of [g, mt]) {
      if (!cand) continue
      const p = mk(cand, reason)
      if (!overlaps(p, done)) return p
    }
    const unclosed = containing.filter((b) => !b.closed).sort((a, b) => b.depth - a.depth)[0]
    if (unclosed) {
      const p = mk(unclosed, reason)
      if (!overlaps(p, done)) return p
    }
    // Fall back to commenting out the single line.
    const lineText = text.split('\n')[errorLine - 1] ?? ''
    if (lineText.trim() && !/\\(begin|end)\s*\{document\}/.test(lineText)) {
      const p: StubPlan = {
        start: starts[errorLine - 1],
        end: starts[errorLine - 1] + lineText.length,
        startLine: errorLine,
        endLine: errorLine,
        env: null,
        reason,
        kind: 'comment'
      }
      if (!overlaps(p, done)) return p
    }
    // Any other containing block, innermost first (e.g. itemize, frame).
    const other = containing.filter((b) => !inPreamble(b.beginLine)).sort((a, b) => b.depth - a.depth)
    for (const b of other) {
      const p = mk(b, reason)
      if (!overlaps(p, done)) return p
    }
  }

  // No usable line: look for structural damage.
  for (const b of blocks) {
    if (b.env === 'document') continue
    if (!b.closed) {
      const p = mk(b, `unclosed \\begin{${b.env}}`)
      if (!overlaps(p, done)) return p
    }
  }
  for (const b of blocks) {
    if (!(GRAPHICS_ENVS.has(b.env) || MATH_TABLE_ENVS.has(b.env)) || !b.closed) continue
    if (braceBalance(masked.slice(b.begin, b.end)) !== 0) {
      const p = mk(b, 'unbalanced braces')
      if (!overlaps(p, done)) return p
    }
  }
  if (docBlock && !/\\end\s*\{document\}/.test(masked)) {
    return {
      start: text.length,
      end: text.length,
      startLine: starts.length,
      endLine: starts.length,
      env: null,
      reason: 'missing \\end{document}',
      kind: 'append',
      appendText: '\n\\end{document}\n'
    }
  }
  return null
}
