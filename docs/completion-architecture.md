# Completion architecture

Kallos completes LaTeX from what is installed on the machine. It has no list of
packages, commands, shapes, arrow tips or colormaps of its own. Every package goes
through the same pipeline: its completion file (`.cwl`, from TeXstudio), its source
files (`.sty`, `.cls`, `.code.tex`, …) and its manual (`.pdf`). The only fixed
grammar is the LaTeX kernel and the three key/value frameworks (see
[The boundary](#the-boundary)).

```
 project text ──► projectIndex.ts ── packages, libraries, declarations, usage
                         │
                         ▼ IPC tex:srcIndex                        IPC tex:docSearch / tex:docKeys
 main/srcindex.ts ◄── kpsewhich ── .sty/.cls/.code.tex   main/docs.ts ◄── doc/**/<pkg>/*.pdf (pdftotext)
   │  shared/latexScan.ts (generic scanner)                │  chunks + BM25 keyword index
   ▼                                                       ▼
 SrcIndex (keys, commands, names by kind, setters,       DocHit[] / DocKey[]
           keywords, usage)                                 │
   │                                                        │
   ▼                                                        │
 renderer: srcCompletion.ts + registry.ts  ◄── cwl.ts (.cwl files of the loaded packages)
   │                                                        │
   ▼                                                        ▼
 editor/completion.ts: Monaco CompletionItemProvider and HoverProvider
```

## 1. Refactoring plan (done)

The old code knew TikZ and pgfplots by name. Each piece was removed and replaced
by a generic signal that also covers packages nobody wrote a rule for:

| Removed (package-specific) | Replaced by (generic) |
|---|---|
| `ANCHORS`, `SPECIAL_NODES`, `COORD_SYSTEMS` lists | Sub-declarations (`\anchor{north}` inside every `\pgfdeclareshape`) and usage mining: `(name.part)` pairs and `(phrase:` forms in the sources and the project. `registry.ts: dotNames(), parenItems()` |
| `BUILTIN_TIPS`, `arrowTips`, `arrowKeys`, `arrowContext` | Names by kind (`\pgfdeclarearrow{name=Stealth}` → kind "arrow"). The kind used after `-{` is the kind of most names the sources write there. Keys for `Stealth[...]` come from the key folder named after that kind (`/pgf/arrow keys`). `registry.ts: punctContext(), punctNames(), keysForNamed()` |
| `PATH_OPS`, `pathOpContext` | Statement commands (cwl signatures that end in `;`, or commands used as `\cmd ... ;`), their words learned from usage (`node[..] {..}`), and the keywords of the package's own parser (`\def\tikz@c ircle{` → `circle`). `registry.ts: statementWords()` |
| `COLOR_KEYS`, `BASE_COLORS`, `MARKS` | Key and argument names name a kind: `fill=#%color`, `mark`, `cycle list name` → kind via `kindTier()`. The lists come from cwl `name#B` lines, the sources' declarations, and the project's `\definecolor`s. `registry.ts: namesOf(), valuesForKey()` |
| `colormap` special case (`colormap=` → `colormap name=`) | Sibling-key rule: when key `K` declares names (`K={name}{spec}`) and a key `K name` exists, picking an existing name inserts `K name=V` |
| `SETTERS` table (`\tikzset` → `/tikz`, …) and default-target regexes | Setters learned from definitions: `\def\x#1{\pgfqkeys{/p}{#1}}`, `\keys_set:nn{m}{#1}`, `\setkeys{f}{#1}`, chains such as `\def\y#1{\x{sub/.cd,#1}}`. `latexScan.ts: scanSetters()` |
| `tikzop` owner in keyvals.ts | A bare word before `[` inside a statement (`node[`, `edge[`): its own command's options, or else the statement command's |
| Hardcoded TikZ library cwl names, `pgfutil@InputIfFileExists`/`pgfplots@input` | Library references `\use<x>library{…}` / `\<x>uselibrary{…}` / `\use<x>module{…}`, loader templates read from `\input{prefix\macro.suffix}`, and every macro whose name contains "input" |
| `tikzstyle`, TikZ node regexes in projectIndex.ts | `scanDecls()` + cwl definers (`%specialDef`, `#s#%kind`, `%envname`) for the project too |
| `TikZ|tikz` in the cwl "takes options" test | cwl placeholder words only (`options`, `keys`, `style`, `key-value`) |

## 2. The package registry

**Discovery.** `projectIndex.ts` scans the open project for `\usepackage`,
`\documentclass` and library loads. `srcCompletion.ts` sends that set to the main
process (`tex:srcIndex`). A package installed through the auto-installer clears the
cache, so its sources are read on the next completion.

**Parsing** (`src/main/srcindex.ts`, `src/shared/latexScan.ts`). Starting from the
package files, the main process follows `\RequirePackage`, `\input`-like macros and
library loads (breadth first, files found with `kpsewhich --miktex-disable-installer`)
and reads every file the same way:

- **Keys**: pgfkeys paths and handlers, l3keys modules, xkeyval families (with
  prefixes), `\DeclareOption`. Their choices and value kinds.
- **Commands**: every public `\def`, `\newcommand`, `\NewDocumentCommand`, … with a
  signature (`[opt]{arg1}`, `*`, delimited `(arg1,arg2)`). `signatureAt()`.
- **Named things by kind**: any declaring command
  `\<prefix>(declare|define|create|provide|new)<kind>{name}`, `\<kind>declare`,
  `\<kind>let`, the pair form `key={name}{spec}`, and sub-declarations used in at
  least three declaration bodies. Declarers that extend another declarer's name
  share its kind (`unifyDeclarers()`).
- **Setters, keywords, usage**: see the table above.

Facts are cached per file (by mtime) on disk in `userData/srcindex-cache.json` and
aggregated into one `SrcIndex` (`types.ts`). The registry in the editor
(`registry.ts`) merges it with the completion files and the project, in this order:
completion-file lists, then project declarations, then sources.

**Why there is no Tree-sitter.** The available LaTeX grammar parses documents, but
package internals use catcode changes, `@` names, delimited parameters
(`\def\x(#1,#2)`) and `\csname` tricks that it cannot represent. The scanner is
therefore a small tokenizer: comment stripping, balanced-group reading (`group()`),
and regular expressions anchored on the kernel's defining commands. It treats every
package identically and runs in milliseconds per file.

## 3. Manuals: the local documentation index

`src/main/docs.ts`, used only as a fallback and for hover, never required:

1. **Find**: package → its `.sty`/`.cls` (one batched `kpsewhich` call) → the TeX
   Directory Structure twin `<root>/doc/<any format>/<folder>/*.pdf`, the package's own
   name first. This works for MiKTeX, TeX Live and user trees.
2. **Extract**: `pdftotext` from the TeX distribution's own bin folder (MiKTeX and
   TeX Live ship it). No Python, no extra download. A missing tool or manual just means
   no results.
3. **Chunk**: pages split at blank lines into ~700-character passages that keep
   their page number. They are cached as JSON in `userData/docs/` and keyed by the
   PDF's mtime, so each manual is converted once.
4. **Index**: an in-memory Okapi BM25 keyword index per manual, rebuilt from the
   cache on first use.
5. **Use**:
   - `docSearch(packages, query)` → the best passages (hover over a command).
   - `docKeys(packages, target)` → keys used in the manual's examples
     `\target[key=value]`, with the values seen. They are offered after the known keys,
     with the example as documentation, or alone when nothing else knows the target.

Conversion runs in the background. The editor waits at most 400 ms for an answer
(`quick()` in completion.ts), so a manual still being converted answers on the next
completion, and typing never blocks on it.

The user's request asked for a vector index (SQLite with sqlite-vss and MiniLM
embeddings). The keyword index was chosen instead: it has no native modules, no model
download and no extra memory, so it runs on low-end machines. It also suits manual
text, where the query is a command or key name, better than semantic similarity.

## 4. Optional local model

A local model is an AI-assistant provider, not part of completion. Settings › AI
assistant lists **Ollama**, **LM Studio** and **llama.cpp server** (all
OpenAI-compatible, `http://localhost:…/v1`). AI features are off by default (master
switch `aiEnabled`). Completion never calls a model, so low-end machines pay nothing.
The assistant can use the same registry through its `list_option_keys` and
`search_package_source` tools.

## 5. How completion reaches the editor

`registerLatexProviders()` in `editor/completion.ts` registers a Monaco
`CompletionItemProvider` and `HoverProvider` for the `latex` language.
`provideCompletionItems(model, position)`:

1. `refreshActivePackages()` loads the `.cwl` files of the project's packages,
   classes and libraries (`cwl.ts`), and `setCwlFacts()` feeds their lists, definers
   and statement commands to the registry.
2. `srcReady()` waits briefly for the current `SrcIndex` (IPC `tex:srcIndex`; cached,
   never blocks for long).
3. Context detection runs on the text before the cursor, first match wins:
   symbol commands → `\command` → `\begin{` → typed arguments (`argContext`, by cwl
   argument names and classification) → punctuation-led options (`punctContext`) →
   parentheses (`parenContext`) → key=value lists (`keyvals.ts` + `resolveKeyCtx`) →
   statement words (`statementWordContext`).
4. Each context returns `monaco.languages.CompletionItem[]`: `label`, `insertText`
   (snippets with `InsertAsSnippet`), `range` (the typed prefix), `kind` (Property for
   keys, EnumMember for flags/names, Value, Function, Struct, …), `sortText` (known keys
   `1…`, project styles `0…`, manual keys `3…`), `detail`, and `documentation` (manual
   examples). Monaco filters and renders them; nothing else in the UI changes.

Key/value lists follow two general rules:

- **Items** end at a top-level `,` or `;`, and also at whitespace after a closed
  `)`, `}` or `]` once the item has its `=`. So comma-less lists such as
  `colormap={m}{rgb255=(1,2,3) rgb255=(4,5,6)}` or `color(0cm)=(blue); color(1cm)=(red)`
  split per item, while `fill=red!20 dra` stays one value.
- **Multi-group values** (`key={a}{b}`): completion files describe only the first
  group, so a later group is answered from the package sources (the words its parser
  accepts there, inserted as `word=(…)` when the parser reads a parenthesised value).

The hover provider shows the completion-file signatures (or the source signature),
the key's choices, and the best manual passage.

Debug entry points (dev builds): `window.__texide.completeIn('\\draw[|]')` returns
the labels at `|`, `window.__texide.suggestAt(text)` returns the key context.

## The boundary

Built in, because they are LaTeX itself and not packages:

- the kernel commands that define and load things (`\newcommand`, `\def`,
  `\NewDocumentCommand`, `\newenvironment`, `\usepackage`, `\RequirePackage`,
  `\documentclass`, `\input`, `\label`, `\ref`, `\begin`, `\end`);
- the standard classes (`article`, `report`, `book`, `letter`, `slides`, `minimal`)
  and TeX length units;
- the three key/value frameworks: pgfkeys (`\pgfkeys`, `\pgfqkeys`, handlers such as
  `/.style`), l3keys (`\keys_define:nn`, `\keys_set:nn`) and xkeyval/keyval
  (`\define@key`, `\setkeys`).

Everything else is learned from the package's own files.
