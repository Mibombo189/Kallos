# TDD evidence: whole-app review fixes (smaller, safer, nothing removed)

Date: 2026-12-05. Kallos 0.4.0. Not a git repository; this file is the record.

## Source

A `/ponytail:ponytail-review` of the whole app found 9 items; the user answered "Fix all".

| # | Finding | Change |
|---|---|---|
| 1 | Invite e-mails never opened: main only passed `http(s)` links, so `mailto:` was dropped while the toast said it opened | One rule `SAFE_URL = /^(https?:\|mailto:)/i` in `src/shared/types.ts`, used by main (window-open, navigation, `shell:openExternal`) and the PDF viewer |
| 2 | A write collaborator or the AI could write `latexmkrc` (Perl latexmk runs on every build) or `.git` hooks; guests could also fetch `.git/config` | `isProtectedPath` in `src/shared/collab.ts` (unshared paths + `latexmkrc`/`.latexmkrc` anywhere); host `safeAbs` refuses unshared paths for every guest request; host `handleFs` refuses protected source and target paths; AI `write_file`/`edit_file` go through `writablePath` |
| 3 | 49 MB of Chromium locale files for 54 unused interface languages | `electronLanguages: [en-US]` in electron-builder.yml |
| 4 | Monaco's TypeScript/CSS/HTML/JSON services (15 MB of workers) bundled into a LaTeX editor | 6-line Vite plugin in electron.vite.config.ts loads an empty module for `languages/features/{typescript,css,html,json}/register.js` |
| 5 | zod, yjs, lib0 shipped in node_modules although only the bundled window code uses them; the Anthropic SDK shipped whole (10.7 MB) | All moved to devDependencies (electron-vite externalizes only `dependencies`), so Vite bundles them; `ws` is the only runtime dependency |
| 6 | 7 functions nobody called | Deleted: `providerLabel`, `hasStore`, `sessionRole`, `debugDocs`, `activePackageNames`, `monacoInstance`, `currentPdf` |
| 7 | 4 bridge channels the window never called (`win:reload` would also skip the save prompt) | Deleted `win:reload`, `settings:keyStatus`, `settings:testKey`, the `collab:guestState` call, plus `keyStatus()` and `testKey()` |
| 8 | 15 llama.cpp CPU builds, some for rare chips | electron-builder `filter` leaves out piledriver, ivybridge, cannonlake, cascadelake, cooperlake, sapphirerapids (files stay in resources/llama) |
| 9 | README repeated the Problems / Log / Output paragraph | Merged |

## RED

Tests added to `tests/collab-ai.test.ts` first. `npm test` failed while building:

```
[MISSING_EXPORT] "isProtectedPath" is not exported by "src/shared/collab.ts".
[MISSING_EXPORT] "SAFE_URL" is not exported by "src/shared/types.ts".
```

## GREEN

```
npm run typecheck -> exit 0
npm test          -> "all tests passed" (442 checks)
npm run build     -> exit 0; out/renderer/assets 29 MB -> 15 MB (workers left: editor, pdf); out/main 0.2 MB -> 1.4 MB (SDK + nspell inside)
```

| What is guaranteed | Test |
|---|---|
| `latexmkrc`, `.latexmkrc`, `chapters/latexmkrc`, `LATEXMKRC`, `.git/hooks/pre-commit`, `main.aux` are protected | collab-ai.test.ts |
| `main.tex`, `chapters/intro.tex`, `latexmkrc.tex`, `notes/latexmkrc-help.md`, `figures/plot.pdf` are not | collab-ai.test.ts |
| `https:`, `http:`, `mailto:` links open outside; `file:`, `javascript:`, `kallos:` and bare paths do not | collab-ai.test.ts |

## Live (dev app, throwaway profiles `rv` host and `rg` guest, collaboration bound to 127.0.0.1, scratch proj-a)

- AI tool runner: `write_file` to `latexmkrc`, `chapters/.latexmkrc`, `.git/hooks/pre-commit` refused ("Kallos does not let the AI change …"); `ai-guard-ok.tex` created.
- Guest with a write invite (made with `api.collab.invite`, not the Invite button): upload `latexmkrc`, create `chapters/.latexmkrc`, create `.git/hooks/pre-commit`, rename `guest-ok.tex` to `.latexmkrc` all refused; creating `guest-ok.tex` allowed; a `get` for `.git/config` (holding a fake token) delivered nothing to the guest profile.
- Bundled Anthropic SDK: `listModels('anthropic')` against a local stub on 127.0.0.1:47999 returned the stub's model (`Anthropic/JS 1.14.0`, key sent).
- Bundled nspell: `spell.check(['Helo','hello'])` -> `[true, false]`.
- Editor: LaTeX colours and completion unchanged (proj-b: 159 TikZ libraries, 71 beamer themes); `script.js` opens with JavaScript colours; `data.json` opens as plain text; no worker loaded; no page errors.
- Not live-tested: the invite e-mail itself (clicking Invite opens the user's mail app; the link rule is unit-tested), items 3 and 8 (they only change the release package; checked after the next `npm run pack`).
- Profiles deleted; scratch files removed; `main.tex` unchanged (SHA-1 0445c593…).

## Release package (`npm run pack`, 2026-12-05 23:28)

| Part | Before | After |
|---|---|---|
| `release\win-unpacked` | 516 MB | 424 MB |
| `resources\app.asar` | 50 MB | 16 MB (node_modules inside: only `ws`; workers: editor, pdf) |
| `locales` | 49 MB (55 files) | 0.6 MB (`en-US.pak`) |
| `resources\llama` | 89 MB | 80 MB (8 `ggml-cpu-*` DLLs: alderlake, haswell, icelake, sandybridge, skylakex, sse42, x64, zen4) |

Smoke launch of the packaged `Kallos.exe` with a throwaway `--kallos-profile=smoke`: window "Kallos" after ~2 s, still alive 5 s later, closed gracefully, no errors in `kallos.log`; profile deleted. Packaged builds have no automation pipe, so features were not driven there.
