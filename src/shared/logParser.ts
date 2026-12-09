// Parser for TeX/LaTeX .log files.
// Works best with `-file-line-error` (errors carry file:line) and a wide
// `max_print_line` (no wrapped paths), which is how Kallos runs the engines.

import type { LogIssue, ParsedLog } from './types'

const FILE_LINE_ERROR = /^((?:[A-Za-z]:)?[^:*?"<>|\r\n]*?):(\d+): (.+)$/
const WARNING = /^(LaTeX|Package ([\w.-]+)|Class ([\w.-]+)|pdfTeX|LuaTeX|XeTeX|Module ([\w.-]+)) (Warning|Info|Error): (.*)$/
const BADBOX = /^(Overfull|Underfull) \\([hv])box (.*?)(?:(?:in paragraph|in alignment|detected) at lines? (\d+)(?:--(\d+))?)?\s*$/
const LINE_REF = /on input line (\d+)/
const CONTEXT_LINE = /^l\.(\d+) (.*)$/
const OUTPUT = /^Output written on (.+?) \((\d+) pages?/
const FILE_NOT_FOUND = /(?:LaTeX Error: )?File [`'"]([^`'"]+)['"] not found/

const FATAL_MARKERS = [
  'Emergency stop',
  'Fatal error occurred',
  'no output PDF file produced',
  'No pages of output',
  'job aborted',
  "TeX capacity exceeded",
  '==> Fatal error'
]

/** Very small tracker for the "( file ... )" nesting TeX prints. */
class FileStack {
  private stack: string[] = []

  feed(line: string): void {
    let i = 0
    while (i < line.length) {
      const ch = line[i]
      if (ch === '(') {
        const rest = line.slice(i)
        // Names with spaces ("Lab Report.bbl") only match when they end in a TeX extension.
        const spaced = /^\(((?:[A-Za-z]:)?[^()\r\n"]*?\.(?:tex|sty|cls|ltx|def|cfg|clo|fd|dtx|ldf|bbl|aux|toc|lof|lot|out|nav|tikz|pgf|lua))(?=[\s()"]|$)/.exec(rest)
        const m = spaced ?? /^\(([^()\s]+)/.exec(rest)
        const cand = m?.[1] ?? ''
        if (cand && looksLikePath(cand)) {
          this.stack.push(cand)
          i += 1 + cand.length
          continue
        }
        this.stack.push('') // non-file paren
      } else if (ch === ')') {
        this.stack.pop()
      }
      i++
    }
  }

  current(): string | null {
    for (let j = this.stack.length - 1; j >= 0; j--) {
      if (this.stack[j]) return this.stack[j]
    }
    return null
  }
}

function looksLikePath(s: string): boolean {
  if (/^[A-Za-z]:[\\/]/.test(s)) return true
  if (s.startsWith('./') || s.startsWith('.\\') || s.startsWith('/')) return true
  return /\.(tex|sty|cls|ltx|def|cfg|clo|fd|dtx|ldf|bbl|aux|toc|lof|lot|out|nav|tikz|pgf|lua|code\.tex)$/i.test(s)
}

/** Normalises a TeX-reported path: forward slashes, strip quotes. */
export function normaliseTexPath(p: string): string {
  return p.replace(/^"|"$/g, '').replace(/\\/g, '/')
}

export interface ErrorSpot {
  /** Text TeX had read on the line before the offending token. */
  before: string
  /** The token TeX stopped at: a command (with any arguments already read) or one character. */
  token: string
  /** The rest of the line, not read yet. */
  after: string
}

/** Where TeX stopped, from its "l.N <read>" / "<rest>" context lines. */
export function errorSpot(context: string | undefined): ErrorSpot | null {
  const lines = (context ?? '').split('\n')
  const i = lines.findIndex((l) => CONTEXT_LINE.test(l))
  if (i < 0) return null
  const read = CONTEXT_LINE.exec(lines[i])![2].replace(/\^\^I/g, '\t').replace(/\s+$/, '')
  const m = /(\\[A-Za-z@]+\*?(?:\[[^\]]*\]|\{[^{}]*\})*|\\.|\S)$/.exec(read)
  if (!m) return null
  return { before: read.slice(0, m.index), token: m[0], after: (lines[i + 1] ?? '').trim() }
}

/** 1-based [start, end) columns of the spot's token in the source line, or null when it cannot be found. */
export function spotColumns(spot: ErrorSpot, sourceLine: string): [number, number] | null {
  // A long line is shown with "..." in front of the part TeX had read.
  const cut = spot.before.startsWith('...')
  const head = (cut ? spot.before.slice(3) : spot.before) + spot.token
  const at = cut ? sourceLine.lastIndexOf(head) : sourceLine.indexOf(head)
  if (at < 0) return null
  const end = at + head.length
  return [end - spot.token.length + 1, end + 1]
}

export function parseLog(log: string): ParsedLog {
  const lines = log.split(/\r?\n/)
  const issues: LogIssue[] = []
  const files = new FileStack()
  const missingFiles = new Set<string>()
  let fatal = false
  let fatalReason: string | null = null
  let pages: number | null = null
  let outputFile: string | null = null
  let rerunNeeded = false
  let needsBiber = false
  let needsBibtex = false
  let capacityExceeded = false

  const collectContext = (start: number, max = 8): { text: string; line: number | null; end: number } => {
    const out: string[] = []
    let ln: number | null = null
    let j = start
    for (; j < lines.length && j < start + max; j++) {
      const l = lines[j]
      if (l.trim() === '' && out.length > 0 && ln !== null) break
      const cm = CONTEXT_LINE.exec(l)
      if (cm) {
        ln = Number(cm[1])
        out.push(l)
        if (j + 1 < lines.length && lines[j + 1].trim() !== '') out.push(lines[j + 1])
        j += 2
        break
      }
      if (/^(Type {2}H <return>|See the .* documentation|\s*\.\.\.\s*$)/.test(l)) continue
      if (l.trim() !== '') out.push(l)
    }
    return { text: out.join('\n'), line: ln, end: j }
  }

  let runaway: string | null = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    if (line.startsWith('Runaway argument?') || line.startsWith('Runaway definition?') || line.startsWith('Runaway text?')) {
      runaway = (lines[i + 1] ?? '').trim()
      i++
      continue
    }

    for (const marker of FATAL_MARKERS) {
      if (line.includes(marker)) {
        fatal = true
        fatalReason ??= line.trim()
        if (marker === 'TeX capacity exceeded') capacityExceeded = true
      }
    }
    if (/Rerun to get|Label\(s\) may have changed|Please rerun LaTeX|Rerun LaTeX|\(rerunfilecheck\).*Rerun/.test(line)) {
      rerunNeeded = true
    }
    if (/Please \(re\)run Biber|run Biber on/.test(line)) needsBiber = true
    if (/Please \(re\)run BibTeX/.test(line)) needsBibtex = true

    const out = OUTPUT.exec(line)
    if (out) {
      outputFile = normaliseTexPath(out[1])
      pages = Number(out[2])
    }

    const fnf = FILE_NOT_FOUND.exec(line)
    if (fnf) missingFiles.add(fnf[1])

    // file:line: message  (file-line-error style)
    const fle = FILE_LINE_ERROR.exec(line)
    if (fle && !/^(LaTeX|Package|Class) /.test(line)) {
      const ctx = collectContext(i + 1)
      const message = fle[3].trim()
      const pkg = /^Package ([\w.-]+) Error/.exec(message)?.[1] ?? /^Class ([\w.-]+) Error/.exec(message)?.[1]
      issues.push({
        severity: 'error',
        file: normaliseTexPath(fle[1]),
        line: Number(fle[2]),
        message,
        context: ctx.text || undefined,
        source: pkg,
        runaway: runaway ?? undefined
      })
      runaway = null
      continue
    }

    // Classic "! message" errors (no file-line-error, or fatal summaries).
    if (line.startsWith('! ')) {
      const ctx = collectContext(i + 1)
      const message = line.slice(2).trim()
      if (/^(Emergency stop\.|==> Fatal error occurred)/.test(message) && issues.some((x) => x.severity === 'error')) {
        // The real cause has already been recorded.
        continue
      }
      issues.push({
        severity: 'error',
        file: files.current() ? normaliseTexPath(files.current()!) : null,
        line: ctx.line,
        message: /File ended while scanning|Paragraph ended before/.test(message) ? `${message} (probably a missing closing brace)` : message,
        context: ctx.text || undefined,
        runaway: runaway ?? undefined
      })
      runaway = null
      continue
    }

    const w = WARNING.exec(line)
    if (w && w[5] !== 'Info') {
      // Gather continuation lines like "(hyperref)                ..."
      let message = w[6]
      let j = i + 1
      const contPrefix = /^\(([\w.-]+)\)\s+/
      while (j < lines.length && (contPrefix.test(lines[j]) || (/^\s{4,}\S/.test(lines[j]) && !lines[j].startsWith(' ')))) {
        message += ' ' + lines[j].replace(contPrefix, '').trim()
        j++
      }
      // Some LaTeX warnings continue on the next unindented lines until a '.'.
      while (j < lines.length && !/[.)]\s*$/.test(message) && lines[j].trim() !== '' && j < i + 4) {
        message += ' ' + lines[j].trim()
        j++
      }
      const lm = LINE_REF.exec(message)
      const source = w[2] ?? w[3] ?? w[4] ?? w[1]
      const isError = w[5] === 'Error'
      issues.push({
        severity: isError ? 'error' : 'warning',
        file: files.current() ? normaliseTexPath(files.current()!) : null,
        line: lm ? Number(lm[1]) : null,
        message: message.replace(/\s+/g, ' ').trim(),
        source
      })
      files.feed(line)
      i = j - 1
      continue
    }

    const bb = BADBOX.exec(line)
    if (bb) {
      issues.push({
        severity: 'badbox',
        file: files.current() ? normaliseTexPath(files.current()!) : null,
        line: bb[4] ? Number(bb[4]) : null,
        message: `${bb[1]} \\${bb[2]}box ${bb[3].trim()}`.trim()
      })
      continue
    }

    files.feed(line)
  }

  // Rerun requests often sit on continuation lines of a warning (which the loop
  // above consumes), so check the whole log as well.
  if (/Rerun to get|Label\(s\) may have changed|Please rerun LaTeX|Rerun LaTeX/.test(log)) rerunNeeded = true
  if (/Please \(re\)run Biber/.test(log)) needsBiber = true
  if (/Please \(re\)run BibTeX/.test(log)) needsBibtex = true

  // De-duplicate identical messages on the same line (TeX often repeats).
  const seen = new Set<string>()
  const unique = issues.filter((x) => {
    const k = `${x.severity}|${x.file}|${x.line}|${x.message}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })

  return {
    issues: unique,
    fatal,
    fatalReason,
    pages,
    outputFile,
    rerunNeeded,
    needsBiber,
    needsBibtex,
    capacityExceeded,
    missingFiles: [...missingFiles]
  }
}

/**
 * Search-engine query for a log line: the message without folders (they hold the user's
 * name), with "LaTeX" added when the line does not say what it is about.
 */
export function webQuery(line: string): string {
  let q = line
    .replace(/^\s*\S+?:\d+:\s*/, '') // file-line-error prefix "./intro.tex:12: "
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\\/\s'`"]+)+[\\/]([^\\/\s'`"]+)/g, '$1')
    .replace(/(?:\.{1,2}[\\/])+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (q && !/tex/i.test(q)) q = 'LaTeX ' + q
  return q.slice(0, 200)
}
