// Small text utilities for LaTeX source.

/** Blank out % comments (keeps offsets and newlines). */
export function maskCommentsLight(text: string): string {
  if (!text.includes('%')) return text
  const out = text.split('')
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '%') continue
    let b = 0
    for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) b++
    if (b % 2 === 1) continue
    while (i < text.length && text[i] !== '\n') out[i++] = ' '
  }
  return out.join('')
}

export function isEscaped(t: string, i: number): boolean {
  let b = 0
  for (let j = i - 1; j >= 0 && t[j] === '\\'; j--) b++
  return b % 2 === 1
}

/** Stack of environments open at the end of `text`. */
export function openEnvs(text: string): string[] {
  const t = maskCommentsLight(text)
  const stack: string[] = []
  for (const m of t.matchAll(/\\(begin|end)\s*\{([^}]+)\}/g)) {
    if (m[1] === 'begin') stack.push(m[2])
    else {
      const i = stack.lastIndexOf(m[2])
      if (i >= 0) stack.length = i
    }
  }
  return stack
}

/** Leading whitespace of the line holding the \begin{env} still open at the end of `text`, or null. */
/** Where "\usepackage{name}" goes: after the preamble's last \usepackage (or the \documentclass); null without one. */
export function usepackageInsert(text: string, name: string): { offset: number; text: string } | null {
  const t = maskCommentsLight(text)
  const end = t.search(/\\begin\s*\{document\}/)
  let at = -1
  for (const m of (end < 0 ? t : t.slice(0, end)).matchAll(/\\(?:documentclass|usepackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\}/g)) at = m.index + m[0].length
  if (at < 0) return null
  const nl = text.indexOf('\n', at)
  return nl < 0 ? { offset: text.length, text: `\n\\usepackage{${name}}` } : { offset: nl + 1, text: `\\usepackage{${name}}\n` }
}

export function beginIndent(text: string, env: string): string | null {
  const t = maskCommentsLight(text)
  const stack: string[] = []
  for (const m of t.matchAll(/\\(begin|end)\s*\{([^}]+)\}/g)) {
    if (m[2] !== env) continue
    if (m[1] === 'end') stack.pop()
    else stack.push(/[ \t]*/.exec(t.slice(t.lastIndexOf('\n', m.index) + 1))![0])
  }
  return stack.at(-1) ?? null
}

export interface OutlineItem {
  kind: 'part' | 'chapter' | 'section' | 'subsection' | 'subsubsection' | 'paragraph' | 'frame' | 'figure' | 'table' | 'label' | 'todo' | 'input'
  level: number
  title: string
  line: number
  file: string
  children: OutlineItem[]
}

const SECTION_LEVEL: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  subparagraph: 6
}

function readGroup(t: string, start: number): { text: string; end: number } | null {
  if (t[start] !== '{') return null
  let depth = 0
  for (let i = start; i < t.length; i++) {
    if (t[i] === '{' && !isEscaped(t, i)) depth++
    else if (t[i] === '}' && !isEscaped(t, i)) {
      depth--
      if (depth === 0) return { text: t.slice(start + 1, i), end: i + 1 }
    }
  }
  return null
}

/** Flat structure list of one file, in source order. */
export function outlineOf(file: string, text: string): OutlineItem[] {
  const t = maskCommentsLight(text)
  const items: OutlineItem[] = []
  const lineStarts = [0]
  for (let i = 0; i < t.length; i++) if (t.charCodeAt(i) === 10) lineStarts.push(i + 1)
  const lineOf = (off: number): number => {
    let lo = 0
    let hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (lineStarts[mid] <= off) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
  const re =
    /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*(?:\[[^\]]*\])?\s*(?=\{)|\\begin\{(frame|figure\*?|table\*?)\}|\\(input|include|subfile)\s*\{([^}]+)\}|\\caption(?:\[[^\]]*\])?\s*(?=\{)|\\frametitle\s*(?=\{)/g
  let m: RegExpExecArray | null
  let pendingFloat: OutlineItem | null = null
  while ((m = re.exec(t))) {
    const line = lineOf(m.index)
    if (m[1]) {
      const g = readGroup(t, re.lastIndex)
      items.push({ kind: (m[1] === 'subparagraph' ? 'paragraph' : m[1]) as OutlineItem['kind'], level: SECTION_LEVEL[m[1]], title: (g?.text ?? '').replace(/\s+/g, ' ').trim(), line, file, children: [] })
    } else if (m[2]) {
      const isFrame = m[2] === 'frame'
      const it: OutlineItem = { kind: isFrame ? 'frame' : m[2].startsWith('figure') ? 'figure' : 'table', level: isFrame ? 3 : 7, title: '', line, file, children: [] }
      if (isFrame) {
        const after = t.slice(re.lastIndex, re.lastIndex + 300)
        const fm = /^\s*(?:<[^>]*>)?\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/.exec(after)
        it.title = fm?.[1]?.trim() ?? ''
      }
      items.push(it)
      pendingFloat = it
    } else if (m[3]) {
      items.push({ kind: 'input', level: 8, title: m[4].trim(), line, file, children: [] })
    } else if (m[0].startsWith('\\caption') && pendingFloat && !pendingFloat.title) {
      const g = readGroup(t, re.lastIndex)
      pendingFloat.title = (g?.text ?? '').replace(/\s+/g, ' ').trim()
    } else if (m[0].startsWith('\\frametitle') && pendingFloat?.kind === 'frame' && !pendingFloat.title) {
      const g = readGroup(t, re.lastIndex)
      pendingFloat.title = (g?.text ?? '').trim()
    }
  }
  // TODO markers
  for (const tm of text.matchAll(/%\s*(TODO|FIXME)[:\s](.*)$/gim)) {
    items.push({ kind: 'todo', level: 9, title: tm[2].trim(), line: lineOf(tm.index!), file, children: [] })
  }
  return items.sort((a, b) => a.line - b.line)
}
