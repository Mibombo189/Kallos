import { stripComments } from '@shared/latexScan'

// Body text only: math, pictures and the preamble hold no prose.
const SKIP_ENVS = /\\begin\{((?:equation|align|alignat|flalign|gather|multline|eqnarray|displaymath|math|\w*picture)\*?)\}[\s\S]*?\\end\{\1\}/g
const MATH = /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$(?:\\.|[^$\\])*\$/g
// Arguments that hold names, not prose (labels, keys, file names).
const NAME_ARGS = /\\(?:label|\w*ref|cite\w*|usepackage|documentclass|includegraphics|input|include|bibliography\w*|url|begin|end)\*?(?:\[[^\]]*\])*\{[^{}]*\}/g

/**
 * Approximate word count of LaTeX source, like a quick TeXcount: words in the document body,
 * without comments, math, command names, option lists or reference/file-name arguments.
 * shortcut: regex-based, nested braces inside skipped arguments are not tracked; use a real tokenizer if exact counts matter.
 */
export function wordCount(src: string): number {
  let t = stripComments(src)
  const begin = t.indexOf('\\begin{document}')
  if (begin >= 0) t = t.slice(begin + '\\begin{document}'.length)
  const end = t.indexOf('\\end{document}')
  if (end >= 0) t = t.slice(0, end)
  t = t
    .replace(SKIP_ENVS, ' ')
    .replace(MATH, ' ')
    .replace(NAME_ARGS, ' ')
    .replace(/\\[A-Za-z@]+\*?(?:\[[^\]]*\])?/g, ' ')
    .replace(/\\./g, ' ')
  return (t.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).filter((w) => /\p{L}/u.test(w)).length
}
