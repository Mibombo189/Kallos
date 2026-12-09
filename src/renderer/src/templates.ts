// New-project templates. "%TITLE%" is replaced by the project name.
// The main file is always written as "<Project Name>.tex", so the PDF is
// "<Project Name>.pdf".

export interface Template {
  id: string
  name: string
  description: string
  main: string
  /** Extra files (relative path -> content). */
  extra?: Record<string, string>
}

const ARTICLE = String.raw`\documentclass[11pt]{article}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{amsmath,amssymb}
\usepackage{graphicx}
\usepackage[margin=1in]{geometry}
\usepackage{hyperref}

\title{%TITLE%}
\author{Author}
\date{\today}

\begin{document}
\maketitle

\section{Introduction}
Start writing here.

\end{document}
`

const REPORT = String.raw`\documentclass[11pt]{article}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{amsmath,amssymb}
\usepackage{graphicx}
\usepackage{booktabs}
\usepackage{siunitx}
\usepackage[margin=1in]{geometry}
\usepackage{hyperref}

\title{%TITLE%}
\author{Author}
\date{\today}

\begin{document}
\maketitle

\begin{abstract}
Summarize the purpose, method, and main result in a few sentences.
\end{abstract}

\section{Introduction}
State the goal of the experiment and cite your sources, e.g.~\cite{example}.

\section{Theory}
\section{Procedure}
\section{Results}
\begin{table}[htbp]
  \centering
  \caption{Measured values.}
  \label{tab:results}
  \begin{tabular}{lS[table-format=2.2]}
    \toprule
    Quantity & {Value} \\
    \midrule
    Example & 1.23 \\
    \bottomrule
  \end{tabular}
\end{table}

\section{Discussion}
\section{Conclusion}

\bibliographystyle{plain}
\bibliography{references}
\end{document}
`

const BEAMER = String.raw`\documentclass{beamer}
\usetheme{Madrid}

\title{%TITLE%}
\author{Author}
\date{\today}

\begin{document}
\frame{\titlepage}

\begin{frame}{Outline}
  \tableofcontents
\end{frame}

\section{Introduction}
\begin{frame}{First slide}
  \begin{itemize}
    \item First point
    \item Second point
  \end{itemize}
\end{frame}
\end{document}
`

const BOOK = String.raw`\documentclass[11pt]{book}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\usepackage{amsmath,amssymb}
\usepackage{graphicx}
\usepackage{hyperref}

\title{%TITLE%}
\author{Author}

\begin{document}
\frontmatter
\maketitle
\tableofcontents

\mainmatter
\chapter{Introduction}
Start writing here.

\backmatter
\end{document}
`

const LETTER = String.raw`\documentclass[11pt]{letter}
\usepackage[T1]{fontenc}
\usepackage{lmodern}
\signature{Your Name}
\address{Your Address \\ City}

\begin{document}
\begin{letter}{Recipient Name \\ Recipient Address}
\opening{Dear Recipient,}

Write the body of the letter here.

\closing{Sincerely,}
\end{letter}
\end{document}
`

const BLANK = String.raw`\documentclass{article}

\begin{document}
Start writing here.
\end{document}
`

const BIB = `@book{example,
  author    = {Ada Author},
  title     = {An Example Reference},
  publisher = {Publisher},
  year      = {2024}
}
`

export const TEMPLATES: Template[] = [
  { id: 'blank', name: 'Blank document', description: 'A minimal article: \\documentclass and an empty document body.', main: BLANK },
  { id: 'article', name: 'Article', description: 'Title, sections, math, graphics, hyperlinks, 1-inch margins.', main: ARTICLE },
  {
    id: 'report',
    name: 'Report / lab report',
    description: 'Abstract, standard report sections, a results table (siunitx + booktabs), bibliography.',
    main: REPORT,
    extra: { 'references.bib': BIB }
  },
  { id: 'beamer', name: 'Presentation (beamer)', description: 'Title slide, outline, and a first content slide.', main: BEAMER },
  { id: 'book', name: 'Book / thesis', description: 'Front matter, table of contents, chapters.', main: BOOK },
  { id: 'letter', name: 'Letter', description: 'A formal letter with address and signature.', main: LETTER }
]

/** Characters Windows does not allow in file or folder names. */
export const INVALID_NAME = /[<>:"/\\|?*\x00-\x1f]/

export function validateProjectName(name: string): string | null {
  const n = name.trim()
  if (!n) return 'Enter a project name.'
  if (INVALID_NAME.test(n)) return 'A name cannot contain < > : " / \\ | ? *'
  if (/[.\s]$/.test(n)) return 'A name cannot end with a dot or a space.'
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) return 'That name is reserved by Windows.'
  if (/[%#~$&{}^]/.test(n)) return 'Avoid % # ~ $ & { } ^ in the name: LaTeX treats them as special characters.'
  return null
}
