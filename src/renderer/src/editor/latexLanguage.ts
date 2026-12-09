import type * as Monaco from 'monaco-editor'

const MATH_ENVS =
  'equation\\*?|align\\*?|alignat\\*?|gather\\*?|multline\\*?|flalign\\*?|eqnarray\\*?|displaymath|math|dmath\\*?'

export const latexMonarch: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.tex',
  brackets: [
    { open: '{', close: '}', token: 'delimiter.curly' },
    { open: '[', close: ']', token: 'delimiter.square' },
    { open: '(', close: ')', token: 'delimiter.parenthesis' }
  ],
  tokenizer: {
    root: [
      [/%.*$/, 'comment'],
      [new RegExp(`(\\\\begin)(\\s*)(\\{)(${MATH_ENVS})(\\})`), ['keyword.env', '', 'delimiter.curly', { token: 'type.env', next: '@mathenv.$4' }, 'delimiter.curly']],
      [/(\\(?:begin|end))(\s*)(\{)([^}]*)(\})/, ['keyword.env', '', 'delimiter.curly', 'type.env', 'delimiter.curly']],
      [/\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph|frametitle)\*?/, 'keyword.section'],
      [/\\(?:label|ref|eqref|cref|Cref|autoref|pageref|nameref|cite[a-zA-Z]*|footcite|textcite|parencite)\b/, 'keyword.ref'],
      [/\\(?:usepackage|RequirePackage|documentclass|input|include|includeonly|includegraphics|usetikzlibrary|usepgfplotslibrary|bibliography|addbibresource|subfile|import)\b/, 'keyword.import'],
      [/\\(?:newcommand|renewcommand|providecommand|def|edef|gdef|let|newenvironment|renewenvironment|DeclareMathOperator|NewDocumentCommand|tikzset|pgfplotsset|tikzstyle)\b/, 'keyword.def'],
      [/\\\[/, { token: 'delimiter.math', next: '@displaymath' }],
      [/\\\(/, { token: 'delimiter.math', next: '@inlinemath' }],
      [/\$\$/, { token: 'delimiter.math', next: '@dollardisplay' }],
      [/\$/, { token: 'delimiter.math', next: '@dollarinline' }],
      [/\\[a-zA-Z@]+\*?/, 'keyword'],
      [/\\./, 'keyword.escape'],
      [/[{}]/, 'delimiter.curly'],
      [/[[\]]/, 'delimiter.square'],
      [/&/, 'delimiter.amp'],
      [/#\d/, 'variable'],
      [/\d+(\.\d+)?(pt|mm|cm|in|em|ex|bp|sp|pc|dd|cc|mu)\b/, 'number.unit'],
      [/[^\\%${}[\]&#\d]+/, '']
    ],
    mathbody: [
      [/%.*$/, 'comment'],
      [/\\[a-zA-Z@]+\*?/, 'keyword.math'],
      [/\\./, 'keyword.math'],
      [/[{}]/, 'delimiter.curly.math'],
      [/[_^]/, 'operator.math'],
      [/\d+(\.\d+)?/, 'number.math'],
      [/[^\\%${}_^\]\d]+/, 'string.math']
    ],
    mathenv: [
      [/(\\end)(\s*)(\{)([^}]*)(\})/, {
        cases: {
          '$4==$S2': ['keyword.env', '', 'delimiter.curly', 'type.env', { token: 'delimiter.curly', next: '@pop' }],
          '@default': ['keyword.math', '', 'delimiter.curly', 'type.env', 'delimiter.curly']
        }
      }],
      [/(\\begin)(\s*)(\{)([^}]*)(\})/, ['keyword.env', '', 'delimiter.curly', 'type.env', 'delimiter.curly']],
      [/&/, 'delimiter.amp'],
      [/\\\\/, 'keyword.math'],
      { include: '@mathbody' }
    ],
    displaymath: [[/\\\]/, { token: 'delimiter.math', next: '@pop' }], { include: '@mathbody' }],
    inlinemath: [[/\\\)/, { token: 'delimiter.math', next: '@pop' }], { include: '@mathbody' }],
    dollardisplay: [[/\$\$/, { token: 'delimiter.math', next: '@pop' }], { include: '@mathbody' }],
    dollarinline: [[/\$/, { token: 'delimiter.math', next: '@pop' }], { include: '@mathbody' }]
  }
}

export const latexConfig: Monaco.languages.LanguageConfiguration = {
  comments: { lineComment: '%' },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')']
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    // "$" is handled in Editor.tsx: it pairs only when no inline math is open.
    { open: '`', close: "'" }
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '$', close: '$' }
  ],
  // "@" belongs to words so \pgf@circ@res@left is one word (selection, completion).
  wordPattern: /(-?\d*\.\d\w*)|(\\?[^`~!#%^&*()\-=+[{\]}|;:'",.<>/?\s\\$]+)/g,
  indentationRules: {
    // Indent after \begin{...} and after a line that leaves a { or [ open; outdent \end{...}, } and ].
    increaseIndentPattern: /^\s*\\begin\{(?!document\})[^}]+\}.*$|^.*[{[]\s*(%.*)?$/,
    decreaseIndentPattern: /^\s*(\\end\{(?!document\})[^}]+\}|[}\]])/
  },
  folding: {
    markers: {
      start: /^\s*%\s*(region|<<<)\b|^\s*\\begin\{(?!document\})/,
      end: /^\s*%\s*(endregion|>>>)\b|^\s*\\end\{(?!document\})/
    }
  }
}

export const bibMonarch: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.bib',
  ignoreCase: true,
  tokenizer: {
    root: [
      [/%.*$/, 'comment'],
      [/@\w+/, 'keyword'],
      [/(\{)(\s*)([^,\s]+)(,)/, ['delimiter.curly', '', 'type.env', 'delimiter']],
      [/\b[a-zA-Z_-]+(?=\s*=)/, 'variable'],
      [/"[^"]*"/, 'string'],
      [/[{}]/, 'delimiter.curly'],
      [/\d+/, 'number']
    ]
  }
}

export function themes(monaco: typeof Monaco): void {
  monaco.editor.defineTheme('texide-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '6b7385', fontStyle: 'italic' },
      { token: 'keyword', foreground: '82aaff' },
      { token: 'keyword.escape', foreground: 'f78c6c' },
      { token: 'keyword.env', foreground: 'c792ea' },
      { token: 'type.env', foreground: 'c3e88d' },
      { token: 'keyword.section', foreground: 'ffcb6b', fontStyle: 'bold' },
      { token: 'keyword.ref', foreground: '89ddff' },
      { token: 'keyword.import', foreground: 'f78c6c' },
      { token: 'keyword.def', foreground: 'ff9cac' },
      { token: 'keyword.math', foreground: 'f07178' },
      { token: 'string.math', foreground: 'e6b673' },
      { token: 'number.math', foreground: 'f78c6c' },
      { token: 'operator.math', foreground: '89ddff' },
      { token: 'delimiter.math', foreground: 'ffcb6b' },
      { token: 'delimiter.curly', foreground: '9aa5ce' },
      { token: 'delimiter.square', foreground: '7aa2f7' },
      { token: 'delimiter.amp', foreground: 'ff9e64' },
      { token: 'number.unit', foreground: 'f78c6c' },
      { token: 'variable', foreground: 'ff9e64' }
    ],
    colors: {
      'editor.background': '#1a1c22',
      'editor.foreground': '#d4d8e2',
      'editorLineNumber.foreground': '#4a5061',
      'editorLineNumber.activeForeground': '#a9b1c6',
      'editor.lineHighlightBackground': '#22252d',
      'editor.selectionBackground': '#33415e',
      'editorCursor.foreground': '#82aaff',
      'editorIndentGuide.background1': '#2a2e38',
      'editorWidget.background': '#20232b',
      'editorSuggestWidget.background': '#1f2229',
      'editorSuggestWidget.border': '#2f3440',
      'editorSuggestWidget.selectedBackground': '#2b3550',
      'editorHoverWidget.background': '#20232b',
      'scrollbarSlider.background': '#3a3f4b66',
      'minimap.background': '#1a1c22'
    }
  })
  monaco.editor.defineTheme('texide-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '8a8f98', fontStyle: 'italic' },
      { token: 'keyword', foreground: '1d4ed8' },
      { token: 'keyword.escape', foreground: 'b45309' },
      { token: 'keyword.env', foreground: '7c3aed' },
      { token: 'type.env', foreground: '15803d' },
      { token: 'keyword.section', foreground: 'b45309', fontStyle: 'bold' },
      { token: 'keyword.ref', foreground: '0e7490' },
      { token: 'keyword.import', foreground: 'c2410c' },
      { token: 'keyword.def', foreground: 'be185d' },
      { token: 'keyword.math', foreground: 'b91c1c' },
      { token: 'string.math', foreground: '92400e' },
      { token: 'number.math', foreground: 'c2410c' },
      { token: 'operator.math', foreground: '0369a1' },
      { token: 'delimiter.math', foreground: 'a16207' },
      { token: 'delimiter.curly', foreground: '64748b' },
      { token: 'delimiter.square', foreground: '2563eb' },
      { token: 'delimiter.amp', foreground: 'c2410c' },
      { token: 'number.unit', foreground: 'c2410c' }
    ],
    colors: {
      'editor.background': '#fbfbfd',
      'editor.lineHighlightBackground': '#f1f3f7',
      'editorLineNumber.foreground': '#a0a6b1'
    }
  })
}
