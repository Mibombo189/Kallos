// Tolerant BibTeX/biblatex reader for the References panel and \cite completion.
// Handles {nested {braces}}, "quoted" values, @string macros with # concatenation,
// and skips @comment/@preamble and entries it cannot read.

export interface BibEntry {
  key: string
  /** Lower-case entry type: article, book, ... */
  type: string
  /** Field values with the outer braces/quotes removed; names lower-case. */
  fields: Record<string, string>
  line: number
}

const MONTHS: Record<string, string> = { jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June', jul: 'July', aug: 'August', sep: 'September', oct: 'October', nov: 'November', dec: 'December' }

export function parseBib(text: string): BibEntry[] {
  const out: BibEntry[] = []
  const strings: Record<string, string> = { ...MONTHS }
  let i = 0
  const n = text.length
  const ws = (): void => {
    while (i < n && /\s/.test(text[i])) i++
  }
  /** A {...} group from text[i] === '{', without the outer braces; null when it never closes. */
  const braced = (): string | null => {
    let depth = 0
    const start = i
    for (; i < n; i++) {
      if (text[i] === '\\') i++
      else if (text[i] === '{') depth++
      else if (text[i] === '}' && --depth === 0) return text.slice(start + 1, i++)
    }
    return null
  }
  const quoted = (): string | null => {
    let depth = 0
    const start = ++i
    for (; i < n; i++) {
      if (text[i] === '\\') i++
      else if (text[i] === '{') depth++
      else if (text[i] === '}') depth--
      else if (text[i] === '"' && depth === 0) return text.slice(start, i++)
    }
    return null
  }
  /** value = part (# part)*; parts are {..}, "..", numbers or @string names. */
  const value = (): string | null => {
    let v = ''
    for (;;) {
      ws()
      let part: string | null
      if (text[i] === '{') part = braced()
      else if (text[i] === '"') part = quoted()
      else {
        const m = /^[^\s,#{}"()=]+/.exec(text.slice(i, i + 200))
        if (!m) return null
        i += m[0].length
        part = /^\d+$/.test(m[0]) ? m[0] : (strings[m[0].toLowerCase()] ?? m[0])
      }
      if (part === null) return null
      v += part
      ws()
      if (text[i] !== '#') return v
      i++
    }
  }
  let lineOff = 0
  let lineNo = 1
  const lineAt = (o: number): number => {
    for (; lineOff < o; lineOff++) if (text.charCodeAt(lineOff) === 10) lineNo++
    return lineNo
  }

  while (i < n) {
    const at = text.indexOf('@', i)
    if (at < 0) break
    i = at + 1
    const tm = /^\s*([A-Za-z]+)\s*([{(])/.exec(text.slice(i, i + 60))
    if (!tm) continue
    const type = tm[1].toLowerCase()
    i += tm[0].length
    const close = tm[2] === '{' ? '}' : ')'
    if (type === 'comment' || type === 'preamble') {
      i--
      if (tm[2] === '{') braced()
      continue
    }
    if (type === 'string') {
      ws()
      const nm = /^[^\s=,{}]+/.exec(text.slice(i, i + 100))
      if (!nm) continue
      i += nm[0].length
      ws()
      if (text[i++] !== '=') continue
      const v = value()
      if (v !== null) strings[nm[0].toLowerCase()] = v
      continue
    }
    ws()
    const km = /^[^\s,{}()]+/.exec(text.slice(i, i + 300))
    if (!km) continue
    const entry: BibEntry = { key: km[0], type, fields: {}, line: lineAt(at) }
    i += km[0].length
    // Fields until the closing brace. A field that cannot be read (an unclosed brace) ends the entry,
    // keeping what was read, and the scan for the next entry resumes where that field started.
    for (;;) {
      ws()
      if (text[i] === ',') {
        i++
        continue
      }
      if (text[i] === close || i >= n) {
        i++
        break
      }
      const fm = /^([^\s=,{}"#()]+)\s*=/.exec(text.slice(i, i + 100))
      if (!fm) break
      i += fm[0].length
      const start = i
      const v = value()
      if (v === null) {
        i = start
        break
      }
      entry.fields[fm[1].toLowerCase()] = v
    }
    out.push(entry)
  }
  return out
}

/** Field text for display: no braces, common accents and commands flattened, spaces collapsed. */
export function plainBib(s: string | undefined): string {
  if (!s) return ''
  const mark = (accent: string, letter: string): string => letter + (ACCENTS[accent] ?? '')
  return s
    .replace(/\\([`'^"~=.])\s*\{?\\?([A-Za-z])\}?/g, (_m, a: string, l: string) => mark(a, l))
    .replace(/\\([uvHckbdr])(?:\s*\{\\?([A-Za-z])\}|\s+([A-Za-z])\b)/g, (_m, a: string, l?: string, l2?: string) => mark(a, l ?? l2 ?? ''))
    .replace(/\\(o|O|ae|AE|oe|OE|aa|AA|l|L|i|j|ss)\b\s*/g, (_m, c: string) => SYMBOLS[c])
    .replace(/\\((?:La|Bib|Xe|Lua|Con)?TeX(?:t)?)\b\s*/g, (_m, c: string) => c)
    .replace(/\\([&%$#_])/g, '$1')
    .replace(/\\[A-Za-z]+\*?\s*/g, '')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFC')
}

const SYMBOLS: Record<string, string> = { o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ', ss: 'ß' }

// TeX accent commands as Unicode combining marks (\"u -> u + U+0308 -> ü after NFC).
const ACCENTS: Record<string, string> = {
  '`': '̀', "'": '́', '^': '̂', '~': '̃', '=': '̄', u: '̆', '.': '̇', '"': '̈',
  r: '̊', H: '̋', v: '̌', d: '̣', c: '̧', k: '̨', b: '̱'
}

/** "Knuth", "Knuth and Lamport", "Knuth et al." from a BibTeX author list. */
export function shortAuthors(s: string | undefined): string {
  const names = plainBib(s)
    .split(/\s+and\s+/i)
    .map((a) => a.trim())
    .filter(Boolean)
  const last = (a: string): string => (a.includes(',') ? a.split(',')[0].trim() : (a.split(' ').pop() ?? a))
  if (!names.length) return ''
  if (names.length === 1) return last(names[0])
  if (names.length === 2) return `${last(names[0])} and ${last(names[1])}`
  return `${last(names[0])} et al.`
}
