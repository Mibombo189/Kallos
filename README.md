<p align="center">
  <img src="resources/kallos-logo.svg" width="96" alt="Kallos logo">
</p>

<h1 align="center">Kallos</h1>

<p align="center">
  <b>A modern LaTeX IDE for Windows.</b><br>
  Completion that knows your packages, builds that survive errors, live collaboration and an optional AI assistant.
</p>

<p align="center">
  <a href="https://github.com/Mibombo189/Kallos/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Mibombo189/Kallos?color=7c3aed"></a>
  <img alt="Platform: Windows x64" src="https://img.shields.io/badge/platform-Windows%20x64-0078D6">
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/github/license/Mibombo189/Kallos"></a>
</p>

<p align="center">
  <a href="https://github.com/Mibombo189/Kallos/releases/latest"><b>Download</b></a> ·
  <a href="docs/guide.md">Guide</a> ·
  <a href="#build-from-source">Build from source</a>
</p>

<p align="center">
  <img src="docs/images/kallos.png" alt="Kallos with a LaTeX document in the editor and its compiled PDF beside it">
</p>

*Kallos* (κάλλος) is Greek for beauty. It builds on what TeXstudio does well and adds what it
lacks: a modern interface, completion that understands nested options, error-tolerant builds,
real-time collaboration and an AI assistant that can look at your PDF.

## Features

- **Completion that knows your packages.** Commands, environments and options for more than
  4,500 packages, plus everything Kallos reads from the packages you have installed. It works
  inside nested options such as `\hypersetup{…}`, `legend style={…}` or `name/.style={…}`.
- **Builds that survive errors.** Kallos keeps building past errors. If TeX stops anyway, the
  broken block becomes a placeholder box and you still get a PDF. Your files are never changed.
- **Fast builds.** The preamble is precompiled in the background, so later builds skip loading
  packages (a TikZ and pgfplots document went from 4.2 s to 1.2 s).
- **Live math preview.** Formulas render above the cursor while you type them.
- **Built-in PDF viewer.** SyncTeX in both directions, clickable links, search, bookmarks and
  dark pages.
- **Missing packages install themselves.** Type `\usepackage{…}` and MiKTeX or TeX Live installs
  the package in the background.
- **Live collaboration.** Invite people by e-mail and edit together with live cursors. Traffic is
  end-to-end encrypted, and no account or cloud service is needed.
- **Optional AI assistant.** Off until you turn it on. Use Claude, ChatGPT, Gemini and others, or a
  built-in local model. It reads the build log and looks at the rendered pages to fix figures and
  layout.

Also: spell check, document outline, project-wide search, templates, and dark and light themes.

<table>
  <tr>
    <td width="50%"><img src="docs/images/completion.png" alt="Completion inside the legend style options of a pgfplots axis"></td>
    <td width="50%"><img src="docs/images/math-preview.png" alt="A rendered formula shown above the cursor inside an equation"></td>
  </tr>
  <tr>
    <td align="center"><sub>Completion inside nested options</sub></td>
    <td align="center"><sub>Live math preview</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/run-with-errors.png" alt="A PDF built despite an error, with the broken figure shown as a placeholder"></td>
    <td width="50%"><img src="docs/images/light-theme.png" alt="Kallos in the light theme"></td>
  </tr>
  <tr>
    <td align="center"><sub>A PDF despite an error: the broken figure becomes a placeholder</sub></td>
    <td align="center"><sub>Light theme</sub></td>
  </tr>
</table>

## Install

1. Download `Kallos-Setup-1.0.1.exe` from the [latest release](https://github.com/Mibombo189/Kallos/releases/latest).
2. Run it. Setup installs Kallos, offers to install MiKTeX if you have no TeX distribution, and
   asks whether you want the built-in local AI (a 3.5 GB download) or an API key instead.

The files are signed with a self-made certificate for now, so Windows says "Unknown publisher"
and SmartScreen may warn you. Choose **More info**, then **Run anyway**.

No installation wanted? Unzip `Kallos-1.0.1-win-x64-portable.zip` anywhere and run `Kallos.exe`.
It keeps its settings in a `data` folder next to it.

To update, run a newer Setup and choose **Update**. Your settings and documents stay.

## Setup

1. **TeX.** Kallos finds MiKTeX or TeX Live by itself. If MiKTeX's first-time setup was never
   finished, click **Finish MiKTeX setup** in the yellow bar.
2. **Write.** Choose **File › New Project** (Ctrl+Shift+N), pick a template and press **F5** to
   compile.
3. **AI assistant (optional).** In **Settings › AI assistant**, turn the assistant on, choose a
   provider and paste your API key. Keys are stored encrypted on your PC.
4. **Collaboration (optional).** Click **Share**, turn collaboration on and invite people by
   e-mail. Everyone needs Kallos 1.0.1 or newer. On the same network or a VPN people connect
   directly; over the internet, use a forwarded port or the [relay server](docs/guide.md#relay-server-optional-for-collaboration-over-the-internet).

The [guide](docs/guide.md) covers every feature, setting and keyboard shortcut.

## Build from source

You need Git and Node.js 22.12 or newer.

```powershell
git clone https://github.com/Mibombo189/Kallos.git
cd Kallos
npm install
npm run dev
```

`npm test` runs the unit tests. `npm run pack` builds the Setup and the portable zip in
`release\<version>\`; see [Release builds](docs/guide.md#release-builds-developers) for signing.

## License

[GPL-3.0-or-later](LICENSE). The completion data comes from
[TeXstudio](https://github.com/texstudio-org/texstudio) (GPLv3); see
[`resources/completion/NOTICE.md`](resources/completion/NOTICE.md).
