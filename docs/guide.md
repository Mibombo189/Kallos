# Kallos guide

Everything Kallos does, in detail. For a short overview, see the [README](../README.md).

*Kallos* (κάλλος) is Greek for beauty. The app was called TeXIDE before 0.4.0; its settings,
API keys and collaboration invitations are moved over automatically on first start, and
`texide://` invitation links keep working.

A modern LaTeX IDE for Windows, built on what TeXstudio does well and adding the things it lacks:
a modern dark UI, completion that understands nested package-option contexts, an
error-tolerant ("run with errors") build, live collaboration by e-mail invitation, and an
optional AI agent (any major provider) that can *look at* the rendered PDF.

## Run it

| What | How |
| --- | --- |
| Install | `Kallos-Setup-<version>.exe` from [Releases](https://github.com/Mibombo189/Kallos/releases) (see "Installing, updating and removing") |
| Portable copy, no installation | unzip `Kallos-<version>-win-x64-portable.zip` from [Releases](https://github.com/Mibombo189/Kallos/releases), run `Kallos.exe` |
| Development mode (hot reload) | double-click `Kallos-dev.cmd` |
| Unit tests | `.tools\node\npm.cmd test` |
| Build the installer and the zip | see "Release builds" |

Needs a TeX distribution (MiKTeX or TeX Live); Setup offers to install MiKTeX when it finds
none. Kallos finds it on PATH, in the per-user or all-users MiKTeX folders, or in
`C:\texlive\<year>`; you can also set the bin folder in Settings › Build & TeX.

If MiKTeX is installed but its first-time setup was never finished, MiKTeX refuses to compile
("It seems that this is a fresh TeX installation"). Kallos detects this and shows a yellow bar
with **Finish MiKTeX setup** (also in Settings › Build & TeX): it registers the installation,
refreshes the package database, records the first update check and enables automatic package
installs. A diagnostic log is kept at `%APPDATA%\Kallos\logs\kallos.log` (Help › Open log folder).

A short animated splash screen shows while Kallos starts.

Setup and every program file are signed by Pantheon Labs. The certificate is self-made for
now, so a PC trusts it only after it is imported there (see "Release builds"). Until then the
permission prompt says "Unknown publisher", SmartScreen may warn ("More info" › "Run anyway")
and reputation-based antivirus (e.g. Norton) can flag the new files. A certificate from a
certificate authority fixes this for everyone (see the roadmap). Kallos itself never asks for
administrator rights and opens no network port unless you turn collaboration on.

## Features

**Editor** – Monaco (the VS Code editor): LaTeX highlighting with math and environment
awareness, bracket colouring, folding by environment and section, multi-cursor, find/replace,
sticky scroll, auto `\end{…}` on Enter, Ctrl+B / Ctrl+I for bold/italic, Ctrl+click on
`\input`/`\include`/`\includegraphics` opens the file. Dark and light themes.

**Completion** – uses TeXstudio's 4,586 `.cwl` completion files (commands, environments,
key/value options for every package), loaded for the packages your project uses. On top of
that, Kallos resolves *nested* contexts that TeXstudio cannot:

* package options: `\usepackage[…]{geometry}`, `\usepackage[…]{hyperref}`, …
* setup commands and environments of any package: `\hypersetup{…}`, `\sisetup{…}`,
  `\begin{tcolorbox}[…]`, `\lstset{…}`, `\captionsetup{…}`, `\setlist[…]{…}`
* nested values: `key={…}` options and `name/.style={…}` style definitions resolve to the right
  key family. Families are built automatically from the completion data, so this works for any
  package that ships key/value lists, not only a few hard-coded ones
* values: choices from the package, colours (including your `\definecolor`s)
* your own styles (`name/.style`), labels for `\ref`, BibTeX keys for `\cite`, project files
  for `\input`/`\includegraphics`, packages and classes.
* values named by convention, found the same way for every package: `\usetheme{` lists the
  installed beamer themes (the files `beamertheme<X>.sty` next to beamer), and
  `\usetheme[…]{Madrid}` lists Madrid's own options (its completion file loads once you pick
  it); `\setdefaultlanguage[…]{greek}` lists Greek's options. `node scripts/cwl-audit.mjs`
  counts every such pattern in the completion files and the TeX tree
  ([docs/completion-audit.md](completion-audit.md)).

Kallos also **reads the installed package sources** (the ground truth, not a hand-written list):
pgfkeys, l3keys and xkeyval/kvoptions definitions with their full paths and choices, package
options, commands with their argument signatures, and every kind of named thing a package
declares (`\pgfdeclareshape`, `\pgfdeclarearrow`, `\definecolor`, `colormap={name}{…}`, …).
No package is special-cased: the same generic scanner reads TikZ, PSTricks, tcolorbox or a
package installed a minute ago (see [docs/completion-architecture.md](completion-architecture.md)).
Installed **package manuals** are indexed too (pdftotext + a keyword index, no extra software):
hovering a command shows the best matching manual passage, and option keys seen in the manual's
examples (`\cmd[key=value]`) are offered after the known ones. That gives:

* deep option keys: `contour gnuplot={levels=…, draw color=…, labels=false}`, arrows.meta
  tips and their options (`-{Stealth[length=3mm]}`), colormap specs (`rgb255=(…)`)
* full key paths typed like folders: `/pgf/number format/` lists `precision`, `fixed`, …
* named things as values: your colormaps (`colormap={myviridis}{…}`) and the package ones for
  `colormap name=`, shapes, patterns, decorations
* TikZ paths: `at (`, `node[…]`, `--`, `circle (` … after `\draw`/`\node`, coordinate systems
  (`axis cs:`, `rel axis cs:`), your node names and anchors (`(a.north)`)
* internal `@` macros (`\pgf@circ@res@left`), only between `\makeatletter` and
  `\makeatother` (and in .sty/.cls files), so they do not crowd normal completion
* symbol commands: `\\`, `\[ … \]`, `\{`, `\,`, `\%`, accents …
* argument-aware lists: inside `\si{…}`/`\qty{…}{…}` only siunitx units; options that load other
  packages (`\usepackage[siunitx]{circuitikz}`) bring their commands along

The list no longer pops up again after a comma, and Enter only accepts a suggestion when it
changes the text, so Enter after `width=8cm,` makes a new line.

**Live math preview** (Ctrl+Alt+M, View menu, Settings › Editor) – while the cursor is inside
`$…$`, `$$…$$`, `\(…\)`, `\[…\]` or a math environment (`equation`, `align`, `gather`,
`multline`, …), a bubble above the cursor renders the formula as you type (KaTeX, offline) and
resizes with it. Half-typed formulas keep the last good rendering (dimmed) with a short hint;
your `\newcommand`/`\DeclareMathOperator` macros are used. Esc hides it for that formula.

**Missing packages install themselves** (Settings › Build & TeX, on by default) – type
`\usepackage{listings}` or `\documentclass{moderncv}` for something you do not have and, once you
stop typing the name, Kallos has MiKTeX install it in the background (TeX Live: tlmgr). The
status bar shows the progress, and completion picks up the new package's commands and options.
Names are only acted on when they stay unchanged for a moment, so half-typed names install
nothing. (Looking packages up never installs anything by itself.)

**Typing helpers** – `$` inserts `$$` only when it starts a formula; inside an open `$…`
it closes it (or steps over the closing `$`). Closing braces/brackets outdent to the level of
their opening line. Ctrl+F finds in the open file (from anywhere in the window), Ctrl+Shift+F
searches all project files (with match case, whole word and regular expressions).

Hover over a command or key to see its signature, package and allowed values.

**Build** – pdfLaTeX, LuaLaTeX, XeLaTeX, latexmk (pdf/lua/xe). Automatic BibTeX/Biber and
reruns, `% !TeX program = lualatex` and `% !TeX root = main.tex` magic comments, per-project
engine and main document, compile on save, optional live preview while typing. Live preview
builds are quiet: errors show in the status bar, the Problems list and the editor, without
messages or panels opening (F5 does that). Hints such as "TeX ran out of memory: switch to
LuaLaTeX".

**Fast builds** (Settings › Build & TeX, on by default) – TeX cannot recompile only the changed
part of a document, but most of a build is usually loading packages. After a pdfLaTeX/XeLaTeX
build, Kallos precompiles the preamble (everything before `\begin{document}`) into a format
file in the background (`mylatexformat`, cached in your profile, not in the project). Later
builds load it and skip the packages: a pgfplots/TikZ/circuitikz document went from 4.2 s to
1.2 s. It is rebuilt when the preamble or a local .sty/.cls file changes, and if a fast build
ever fails Kallos builds again the normal way. Live preview builds also skip the extra
BibTeX/rerun passes (the next save does a full build).

**Appearance** (Settings › General) – interface scale that follows the slider live (also Ctrl+= / Ctrl+- / Ctrl+0; 115%
by default), accent colour, status bar; Editor tab: font, line height, tab size, cursor style,
line numbers, visible spaces, bracket colours, sticky scroll.

**Run with errors** (title-bar toggle, on by default) – the build never halts on the first
error. If TeX dies anyway (a fatal error such as an unclosed brace while you are still
typing), Kallos builds a shadow copy in which the broken block (picture environment, align, tabular,
unclosed environment, bad line) is replaced by a visible placeholder box, and shows that PDF
with a banner. Your files are never modified, and line numbers stay identical, so SyncTeX and
error locations still point at your real source. With the toggle off the build stops at the
first error (`-halt-on-error`).

**PDF viewer** – built-in pdf.js viewer that behaves like a real PDF reader: clickable links
(table of contents, `\ref`, `\cite`, footnotes, `\href`/`\url` open in your browser), Back
(Alt+Left) after following a link, selectable and copyable text, find in PDF (Ctrl+F),
bookmarks (the PDF outline), fillable form fields, page number box. Continuous scroll, fit
width/page, Ctrl+wheel zoom, keeps your scroll position across rebuilds, optional dark pages.
SyncTeX both ways: Ctrl+click (or double-click) in the PDF jumps to the source; Ctrl+Alt+J in
the editor highlights the spot in the PDF.

**File tabs** – every file opens in a tab inside the IDE: text files in the editor; images
(PNG, JPEG, GIF, BMP, WebP, AVIF, SVG, ICO, TIFF) in an image viewer with zoom and size info;
PDFs in their own interactive viewer; EPS/PS converted on the fly (MiKTeX's epstopdf). Any
other type shows a "Cannot Render File Type" page with Open with default app, Show in File
Explorer, and Open as text anyway. Tabs reload when the file changes on disk.
Right-click a tab for Close, Close others, Close to the right, Close saved, Close all, Copy path,
Copy relative path and Reveal in File Explorer; drag tabs to reorder them. Each project reopens
with its tabs, their order and the active tab (files deleted meanwhile are skipped), plus its
sidebar view, panel sizes, and each PDF's zoom and scroll position.

**Closing safely** – closing a tab (Ctrl+W, ×, tab menu) or the window (×, File › Exit,
Alt+F4, taskbar) with unsaved changes asks Save / Don't save / Cancel, the same prompt everywhere.

**Right-click menus** – tabs, file tree, PDF viewer (copy, go to source, zoom, save a copy),
Problems (copy, go to line, "Fix this error" when the AI is on), Log (copy line/all, search the
web), Outline (go to, copy label, insert `\ref`), References (insert `\cite`, copy key, open the
.bib entry) and Search results (open, copy line, replace this match). Shift+F10 or the menu key
opens each one from the keyboard; in the file tree F2 renames and Delete deletes.

**Writing comfort** (Settings › Editor) – autosave: off, after a 1-second pause, or when the
editor loses focus. Spell check (off by default) checks prose only: command and environment
names, labels, citation and reference keys, math and verbatim are skipped. It uses Hunspell
dictionaries that ship with Kallos (English, US; works offline). Quick fixes (Ctrl+.) offer
corrections and "Add to the dictionary"; added words are kept in `dictionary.txt` in the app's
data folder. More languages: put a folder `<lang>\index.aff` + `index.dic` in
`resources\dictionaries`.
Search all files (Ctrl+Shift+F) also finds text you have not saved yet.

**Problems / Log / Output** (Ctrl+J) – parsed errors and warnings with TeX context, click to
jump; raw log; live compiler output. Errors also appear as squiggles in the editor. "Runaway
argument" errors (no line number from TeX) are located by matching the runaway text. Each
problem has a copy button; "Copy all" copies everything in the open tab (all problems, the whole
log, or the build output).

**New project** (File › New Project…, Ctrl+Shift+N) – type a name such as "Lab Report", pick a
location and a template (blank, article, report/lab report, presentation, book/thesis, letter):
Kallos creates `<location>\Lab Report\Lab Report.tex`, and compiling gives `Lab Report.pdf`.

**File navigation** – explorer with one **+** button: New file, New folder, Import files,
Import folder (also in File menu and in a folder's right-click menu: "Import … here"). Importing
**moves** the files into the project (from another drive: copies, then deletes the original).
Drag files or folders from File Explorer onto the window (project root) or onto a
folder in the explorer; hold Ctrl to copy instead of move. Drag items inside the explorer to
move them between folders (open tabs follow), or out of the window to get a copy in File Explorer.
Ctrl+click selects several items (delete or drag them together). Name clashes ask Replace / Keep
both / Skip. Rename, delete (**permanent**, no Recycle Bin; in a project shared with you, the
owner's Kallos moves it to their Recycle Bin), "set as main document", reveal in Explorer.
Right-click a recent project on the home screen to open, reveal, remove it from the list or
delete the whole project (refused for drive roots and your home, Documents, Desktop and
Downloads folders). Structure outline
across `\input`/`\include` (sections, figures with captions, beamer frames, `% TODO` markers).

**Collaboration** (title bar **Share**, or the people icon) – per project:

* **Master switch**: on = invited people can open the project; off = everyone who has it open is
  disconnected with a message, nobody can open it, and all invitations are kept, so turning it
  back on needs no new invitations.
* **Invite by e-mail**: enter an address and choose *Can edit* or *Read only*; Kallos opens your
  e-mail app with the invitation (the `texide://join/…` link is also copied). The collaborator
  clicks the link (or File › Join Shared Project… and pastes it). Kallos remembers projects
  shared with you (Join dialog › "Shared with you before").
* **People list**: everyone who accepted, their access level (change it at any time: applies
  immediately), whether they have the project open, and where they are ("Editing main.tex:42",
  click to jump there). Pending invitations can be re-sent, copied or cancelled; people can be
  removed (they are disconnected and the invitation stops working).
* **Live editing**: everyone's edits merge in real time (Yjs CRDT), with each person's cursor
  and selection shown in their colour with their name. Ctrl+Z undoes only your own edits.
  Edits are saved to the owner's files as you type.
* **Live preview is always on** while you collaborate, for the owner (from the moment the master
  switch is on) and for everyone who joined: the setting is ticked and locked in Settings › Build
  & TeX and in the Build menu. Your own setting is not changed, so it applies again, unlocked, when
  collaboration ends. Everyone's PDF follows everyone's edits, also in files you do not have open,
  and is rebuilt about every 5 seconds while people keep typing. The delay stays yours to set. On a
  computer without TeX the automatic builds are skipped. Every computer needs Kallos 1.0.1 or newer
  for this.
* Collaborators get a local copy of the project (all files, kept in sync) and compile on their
  own computer, so the PDF, SyncTeX and the log all work as usual. Read-only collaborators cannot
  type, create, rename, delete or import; the owner's Kallos enforces it.
* **Connection**: the owner's Kallos is the server, so collaborators connect while the owner has
  the project open (they wait and reconnect automatically when the owner comes back). Same network
  or a VPN such as Tailscale works directly; from the internet use a forwarded port ("Public
  address") or a relay server (`relay/kallos-relay.mjs`, see below). Traffic is end-to-end
  encrypted (AES-256-GCM, keys derived from each person's secret invitation token), so a relay
  cannot read projects. Windows asks once to allow Kallos through the firewall.

**AI assistant** (Ctrl+Shift+A) – **off by default**: Settings › AI assistant › "Enable the AI
assistant" (when off, it is hidden and Kallos never contacts an AI service). Providers:
Anthropic (Claude), OpenAI, Google Gemini, DeepSeek, Qwen (Alibaba Cloud), xAI Grok, Mistral,
Moonshot Kimi, Z.ai GLM, Groq, OpenRouter, Together, local models through Ollama or LM Studio,
and any other OpenAI-compatible API (enter its base URL). One key per provider, stored encrypted
with Windows DPAPI; "Load models" lists what your key can use; "The model can see images" decides
whether it may look at rendered pages. It can:

* list, read, search and edit project files (each edit can be reverted from the chat),
* compile and read the parsed errors or the raw log,
* **render PDF pages to images and look at them**: either a page/region, or jump via SyncTeX
  to where a given source line is rendered and zoom there. This lets it fix figures, plots,
  tables and layout problems that never show up in the log,
* look up valid option keys (same database as completion) and grep the installed package
  sources instead of guessing option names.

Model, effort level, and "allow edits" are in Settings › AI assistant. Only the AI feature and
collaboration over the internet need a network; everything else works offline.

## Relay server (optional, for collaboration over the internet)

`relay/kallos-relay.mjs` is a small Node.js program that forwards encrypted collaboration traffic,
so nobody needs to open ports on their router. Run it on any server with Node 18+:

```
cd relay
npm install
node kallos-relay.mjs --port 8080
```

Put it behind HTTPS (most hosts or a reverse proxy do this) and enter its address, e.g.
`wss://relay.example.com`, in Collaboration › Connection › Relay server. Send invitations after
setting it so the links contain it. The relay only sees encrypted frames.

## Installing, updating and removing

Setup (`Kallos-Setup-<version>.exe`) installs Kallos for all users in `C:\Program Files\Kallos`,
so Windows asks for permission once.

* **Local AI.** Setup first checks the PC (graphics memory, memory, AVX2, free space) and says
  whether the built-in model would run smoothly, slowly or not well. Then it asks plainly:
  install the local model (about 3.5 GB, downloaded the first time Kallos starts), or use an
  API key from Claude, ChatGPT, Gemini and others in Settings › AI assistant instead.
* **Requirements.** It looks for a TeX distribution and for the Microsoft Visual C++ Runtime
  (only the local AI needs it) and offers to install what is missing. Downloads are checked
  before they run: MiKTeX against the SHA-256 that miktex.org publishes (MiKTeX is not
  code-signed), the runtime for Microsoft's signature. MiKTeX's own setup then opens.
* **Shortcuts and files.** Start menu entry, an optional desktop shortcut, `.tex` and `.bib`
  files, and `kallos://` invitation links. Windows lets only the user pin programs to the
  taskbar, so Kallos shows a tip on its first start instead. If another editor already opens
  `.tex` files, Windows keeps that choice; the last page of Setup opens Windows Default apps.
* **Already installed.** Running Setup again offers: check for updates, update (or repair)
  with the version in this Setup, **Remove Kallos and everything it saved**, or close.
  Removing everything deletes the program, `%APPDATA%\Kallos` and every `Kallos-<profile>`
  folder (settings, API keys, chat memory, logs, caches, backups), the old `TeXIDE` folders,
  the local AI model (`%LOCALAPPDATA%\Kallos`), the update cache, Kallos's temporary folders,
  and the `.kallos` folders it made inside projects (Kallos lists them in `footprint.txt`).
  Documents are never deleted. MiKTeX is removed only if you tick it (its console opens on
  the clean-up page). Uninstalling from Windows Settings keeps your data, as usual.
* **Background updates.** An installed Kallos checks for updates every 6 hours, downloads a
  newer version and installs it when Kallos closes ("Restart and update" in the status bar,
  on/off in Settings › General › Updates). It accepts only updates signed by Pantheon Labs
  with a certificate the PC trusts. Updates stay off until the update address in
  `electron-builder.yml` (`publish.url`, a `.invalid` placeholder for now) is set.
* **Portable copy.** Unzip `Kallos-<version>-win-x64-portable.zip` anywhere and run
  `Kallos.exe`. It keeps everything (settings, AI model) in a `data` folder beside
  `Kallos.exe`, leaves nothing on the PC, and does not update itself or register files and
  links. (`release\<version>\win-unpacked\Kallos.exe` behaves the same way.)

## Release builds (developers)

```powershell
$env:CSC_LINK = "$env:USERPROFILE\.pantheon-signing\pantheon-labs.pfx"
$env:CSC_KEY_PASSWORD = [Net.NetworkCredential]::new('', (Import-Clixml "$env:USERPROFILE\.pantheon-signing\password.xml")).Password
.tools\node\npm.cmd run pack
Remove-Item Env:CSC_KEY_PASSWORD
```

`password.xml` holds the `.pfx` password, encrypted for your Windows account on this PC
(`Export-Clixml`), so it opens nowhere else. Keep the password in a password manager too: it is
the only way to use the `.pfx` on another PC or after the account is reset.

The output goes to `release\<version>\`: `Kallos-Setup-<version>.exe`, the portable zip,
`latest.yml` and the `.blockmap`. To publish an update, upload the setup, `latest.yml` and the
`.blockmap` to the update address. Without `CSC_LINK` the build is unsigned, and installed
copies refuse it as an update.

The certificate (`pantheon-labs.cer`, "CN=Pantheon Labs", valid until December 2031) is
self-made. It is not a certificate authority: it can sign programs, but it cannot issue other
certificates. A PC trusts it, shows "Pantheon Labs" in the permission prompt and accepts updates
only after this is run once in an administrator PowerShell in that folder:

> **Import the certificate only on your own PCs. A PC that trusts it accepts anything signed
> with this key.**

```powershell
Import-Certificate -FilePath pantheon-labs.cer -CertStoreLocation Cert:\LocalMachine\Root
Import-Certificate -FilePath pantheon-labs.cer -CertStoreLocation Cert:\LocalMachine\TrustedPublisher
```

The certificate used until December 2026 (thumbprint `34C7D5465F644C14C0210329EE6D5B99BA022CF9`)
was also a certificate authority. Remove it from every PC that trusted it, in an administrator
PowerShell:

```powershell
$old = '34C7D5465F644C14C0210329EE6D5B99BA022CF9'
foreach ($store in 'Root', 'TrustedPublisher') {
  $cert = "Cert:\LocalMachine\$store\$old"
  if (Test-Path $cert) { Remove-Item $cert }
}
```

For public releases, replace the `.pfx` with one from a certificate authority issued to
"Pantheon Labs" (the updater checks that name).

## Testing (developers)

`KALLOS_AUTOMATION=<name>` (development builds only) opens a private local pipe that
`scripts/cdp.mjs <name> eval|shot|raw` uses to drive the app. It replaces Chromium's remote
debugging port, which antivirus software treats as malware behaviour.

## Trying collaboration on one PC

`Kallos.exe --kallos-profile=friend` starts a second, independent Kallos (own settings and
identity) so you can invite yourself and test both sides.

## Keyboard shortcuts

F5 / Ctrl+Enter compile · Ctrl+S save (compiles if "compile on save") · Ctrl+Shift+S save all ·
Ctrl+O open folder · Ctrl+N new file · Ctrl+W close tab · Shift+F10 right-click menu · Ctrl+Alt+J show in PDF · Ctrl+click PDF → source ·
Ctrl+Space completion · Ctrl+J messages panel · Ctrl+Alt+B sidebar · Ctrl+Alt+P PDF pane ·
Ctrl+F find · Ctrl+Shift+F search all files · Ctrl+= / Ctrl+- / Ctrl+0 interface scale ·
Ctrl+Alt+M live math preview · Ctrl+Shift+A AI assistant (when enabled) · Ctrl+, settings · F1 command palette · in the PDF: Ctrl+F find, Alt+Left back

## Project layout

```
src/main/        Electron main process: TeX detection, build pipeline, tolerant recovery,
                 SyncTeX, file service (import/move, EPS preview), AI provider proxy (holds the
                 API keys), collaboration server/client (collab/)
src/preload/     contextBridge API exposed to the UI
src/shared/      types and the .log parser
src/renderer/    React UI, Monaco setup, cwl parser + keyval context engine, pdf.js viewer,
                 file viewers, agent loop and tools, collaboration (Yjs binding, cursors)
relay/           optional relay server for collaboration over the internet
build/           Setup wizard (installer.nsh), its download checks (kallos-setup.ps1), icons
scripts/         build helpers (version info and signing after packaging), test runner
resources/       TeXstudio completion files (GPLv3, see NOTICE.md), icon
tests/           unit tests (log parser, recovery, keyval contexts, cwl parsing, invites,
                 encryption, AI message conversion)
.tools/node/     portable Node.js used to build (not needed to run the packaged app)
```

## Licence note

The completion data comes from TeXstudio (GPLv3), so Kallos as distributed is
GPL-3.0-or-later. See `resources/completion/NOTICE.md`. The spell-check dictionary is the
SCOWL en_US Hunspell dictionary (MIT AND BSD, `resources/dictionaries/en-US/license`), read by
nspell (MIT).

## Roadmap to the final product

* A code-signing certificate from a certificate authority, replacing the self-made one.
* An update server: set `publish.url` in `electron-builder.yml` and upload each release.
* Collaboration: comments/chat, an always-on hosted mode (project stays reachable when the
  owner is offline), sending e-mail directly instead of through the mail app.
* Symbol palette, table/figure wizards, word count, multi-root projects.
* Index keys straight from installed package sources to cover packages without a `.cwl`.
