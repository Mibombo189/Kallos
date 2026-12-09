import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import { registerLatexProviders } from './completion'
import { bibMonarch, latexConfig, latexMonarch, themes } from './latexLanguage'

declare global {
  interface Window {
    MonacoEnvironment?: monaco.Environment
  }
}

self.MonacoEnvironment = {
  getWorker: () => new EditorWorker()
}

let ready = false

export function setupMonaco(): typeof monaco {
  if (ready) return monaco
  ready = true
  monaco.languages.register({ id: 'latex', extensions: ['.tex', '.sty', '.cls', '.ltx', '.dtx', '.tikz', '.pgf', '.bbx', '.cbx', '.lbx', '.clo'], aliases: ['LaTeX', 'latex'] })
  monaco.languages.setMonarchTokensProvider('latex', latexMonarch)
  monaco.languages.setLanguageConfiguration('latex', latexConfig)
  monaco.languages.register({ id: 'bibtex', extensions: ['.bib'], aliases: ['BibTeX'] })
  monaco.languages.setMonarchTokensProvider('bibtex', bibMonarch)
  monaco.languages.setLanguageConfiguration('bibtex', { comments: { lineComment: '%' }, brackets: [['{', '}']], autoClosingPairs: [{ open: '{', close: '}' }, { open: '"', close: '"' }] })
  themes(monaco)
  registerLatexProviders(monaco)
  registerStructureProviders()
  return monaco
}

function registerStructureProviders(): void {
  // Folding for \begin..\end and sectioning commands.
  monaco.languages.registerFoldingRangeProvider('latex', {
    provideFoldingRanges(model) {
      const ranges: monaco.languages.FoldingRange[] = []
      const stack: { env: string; line: number }[] = []
      const sections: { level: number; line: number }[] = []
      const levels: Record<string, number> = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5 }
      const n = model.getLineCount()
      for (let i = 1; i <= n; i++) {
        const l = model.getLineContent(i).replace(/(^|[^\\])%.*$/, '$1')
        for (const m of l.matchAll(/\\(begin|end)\{([^}]+)\}/g)) {
          if (m[2] === 'document') continue
          if (m[1] === 'begin') stack.push({ env: m[2], line: i })
          else {
            const k = stack.map((s) => s.env).lastIndexOf(m[2])
            if (k >= 0) {
              const s = stack[k]
              stack.length = k
              if (i > s.line) ranges.push({ start: s.line, end: i - 0, kind: monaco.languages.FoldingRangeKind.Region })
            }
          }
        }
        const sm = /^\s*\\(part|chapter|section|subsection|subsubsection|paragraph)\*?[[{]/.exec(l)
        const endDoc = /\\end\{document\}/.test(l)
        if (sm || endDoc) {
          const lvl = sm ? levels[sm[1]] : -1
          while (sections.length && sections[sections.length - 1].level >= lvl) {
            const s = sections.pop()!
            if (i - 1 > s.line) ranges.push({ start: s.line, end: i - 1 })
          }
          if (sm) sections.push({ level: lvl, line: i })
        }
      }
      for (const s of sections) if (n > s.line) ranges.push({ start: s.line, end: n })
      return ranges
    }
  })

  // Ctrl+click on \input{...} / \include{...} / \includegraphics{...}
  monaco.languages.registerLinkProvider('latex', {
    provideLinks(model) {
      const links: monaco.languages.ILink[] = []
      const n = model.getLineCount()
      for (let i = 1; i <= n; i++) {
        const l = model.getLineContent(i)
        for (const m of l.matchAll(/\\(input|include|subfile|includegraphics|bibliography|addbibresource)(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
          const start = m.index! + m[0].indexOf('{') + 2
          links.push({
            range: new monaco.Range(i, start, i, start + m[2].length),
            url: monaco.Uri.parse(`texide-open:${encodeURIComponent(m[2])}?cmd=${m[1]}`),
            tooltip: 'Open file (Ctrl+click)'
          })
        }
      }
      return { links }
    }
  })
}

export { monaco }
