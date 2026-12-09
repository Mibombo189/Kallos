# TDD evidence: neglected details (Part A) and generic completion patterns (Part B)

Date: 2026-12-05. Kallos 0.4.0. Not a git repository, so there are no checkpoint commits; this file is the record.

## Source plan

Inline `/ecc:plan` in the chat session, approved with "/ecc:tdd-workflow Yes, proceed". No `*.plan.md` file.
Approved changes to the request:

- P1: the dynamic fallback (B4) already exists in `src/main/srcindex.ts`; only gaps were filled.
- P2: "Replace this match" edits the buffer only; nothing is saved.
- P3: "Search the web for this error" strips paths from the query.
- P4: spell check is off by default; no dictionary download without asking.
- P5: the autosave delay is fixed at 1 second.
- P6: a file family is listed from the defining package's folder, cached by modification time.
- P7: one three-button prompt (Save / Don't save / Cancel) everywhere.
- P8: native dialogs are answered in tests through a development-only automation seam (`KALLOS_AUTOMATION`).

## User journeys

1. As a writer, I never lose unsaved work when I close a tab or the window.
2. As a keyboard user, every right-click menu opens with Shift+F10 and every icon button has a name.
3. As a user with many tabs, I can close groups of tabs, reorder them, and get them back when I reopen the project.
4. As a user, the app remembers my sidebar, panel sizes and PDF zoom/position per project.
5. As a writer, I can turn on autosave and spell check that ignores LaTeX markup.
6. As a beamer user, `\usetheme{` lists the installed themes and `\usetheme[` lists the chosen theme's options.
7. As a user of any package, values named by a placeholder or by `#keyvals:\cmd/<value>` blocks complete without per-package code.

## RED

`tests/neglected.test.ts` (Part A logic) was written first. `npm test` failed while building the test bundle:

```
[UNRESOLVED_IMPORT] Could not resolve '../src/renderer/src/util/tabOps' in tests/neglected.test.ts
[UNRESOLVED_IMPORT] Could not resolve '../src/renderer/src/editor/prose' in tests/neglected.test.ts
```

After the modules existed, the web-search block failed at run time: `FAIL folders dropped, file name kept`.

`tests/patterns.test.ts` (Part B) was written first. `npm test` failed while building:

```
[UNRESOLVED_IMPORT] Could not resolve '../src/renderer/src/editor/placeholders' in tests/patterns.test.ts
```

and `fileNameStems` was not yet exported by `src/shared/latexScan.ts`. With those in place, the `\cmd/<value>` block failed at run time:

```
FAIL options of a named value
FAIL theme options, typed prefix
FAIL first value of a list
FAIL falls back to the command (alt)
FAIL environment options of a named value
```

## GREEN (final run)

```
npm run typecheck -> exit 0
npm test          -> "all tests passed" (438 checks; neglected.test.ts 30, patterns.test.ts 34, spell.test.ts 14)
npm run build     -> exit 0
```

## Task report

| Task | What was done | Unit tests | Live check (profile `na`, scratch projects) |
|---|---|---|---|
| A1 close guard | Main intercepts the window close and asks the renderer; File › Exit goes through the same path | none (IPC + native dialog) | ×+Cancel keeps window; ×+Don't save closes, file unchanged; ×+Save writes then closes; File › Exit same |
| A2 menus | One shared context menu on PDF, Problems, Outline, References, Search, Log, tree, tabs; Shift+F10 | `webQuery` (5 checks) | each menu opened, each action run once; PDF menu render bug found and fixed |
| A3 tabs | Close to the right / all / saved, copy paths, reveal; drag reorder; restore per project | `tabsToClose`, `moveTab`, `restoreTabs` (15 checks) | multi-close prompt; drag order; restart restores tabs and active tab; deleted file skipped silently |
| A4 view state | Sidebar view, panel sizes, per-PDF zoom/page/offset in the existing per-project settings | none | values saved, reset, restored after reopen |
| A5 writing comfort | Autosave Off / 1 s delay / focus loss; spell check over prose words only | `proseWords` (10 checks) | autosave timings; word list on a real file; underlines and quick fixes (see "Spell check fix" below) |
| A6 accessibility | aria-label equal to the tooltip on every icon button; "Label (Keys)" tooltips | none | DOM audit: 33 unnamed buttons before, 0 after; 21 label/tooltip pairs equal |
| A7 polish | Menu shortcuts (Exit Alt+F4, Close Tab Ctrl+W); Ctrl+W through the prompt; sweep fixes | none | Ctrl+W dirty/clean; tree F2/Delete/Shift+F10; search finds unsaved text |
| B1 families | Placeholder stem → `<stem><X>` files confirmed by the package's source and folder; chosen member's cwl loaded lazily | 20 checks | `\usetheme{` 71 items; `\usetheme[|]{Berkeley}` (not in the document) → Berkeley options after lazy load |
| B2 `\cmd/<value>` | keyvals.ts targets `\cmd/<value>` for any command and environment, falling back to `\cmd` | 11 checks | `\usetheme[|]{Madrid}` → secheader; `\setdefaultlanguage[|]{greek}` → variant, numerals… |
| B3 audit | `scripts/cwl-audit.mjs` → `docs/completion-audit.md` | none (script) | ran over 4586 cwls + kpsewhich (`--miktex-disable-installer`) |
| B4 fallback | already in srcindex (P1); hardcoded `tikzlibrary` name removed from `searchPackageSource` | existing srcindex tests | — |
| B5 tests | one block per pattern class | 34 checks | — |
| B6 live | real suggest widget | — | `\usetheme{`, `\usetheme[`, `\usetikzlibrary{`, `\setdefaultlanguage[` |

## Test specification

| # | What is guaranteed | Test | Type | Result |
|---|---|---|---|---|
| 1 | Close others / to the right / all / saved pick the right tabs; saved skips dirty tabs | neglected.test.ts › tab operations | unit | PASS |
| 2 | Moving a tab reorders without mutating the input; out-of-range keeps order | neglected.test.ts › tab operations | unit | PASS |
| 3 | Restore skips missing files; a missing active tab falls back to the last tab | neglected.test.ts › tab operations | unit | PASS |
| 4 | Web query drops `file:line` and folders, caps length, adds "LaTeX" | neglected.test.ts › web search query | unit | PASS |
| 5 | Spell check sees prose and prose arguments, never labels, refs, math, verbatim, comments, optional args | neglected.test.ts › words spell check sees | unit | PASS |
| 6 | Placeholder stems: words joined, lower case, snippet marks and `%types` dropped | patterns.test.ts › placeholder stems | unit | PASS |
| 7 | File-name stems come only from names a package builds (`#1`, macros, loader args), not files loaded as themselves | patterns.test.ts › file-name stems | unit | PASS |
| 8 | A family needs the stem in the source, ≥ 2 sibling files, stem ≥ 4 letters; prefixes and single siblings are rejected | patterns.test.ts › file families | unit | PASS |
| 9 | Library names keep dots; library loads in the document are found | patterns.test.ts › library families | unit | PASS |
| 10 | `\cmd/<X>` targets give the values of one command, not of a longer name | patterns.test.ts › values named by `\cmd/<value>` | unit | PASS |
| 11 | `\cmd[…]{value}` and `\begin{env}[…]{value}` use the `/<value>` target, with the plain target as fallback; package options unchanged | patterns.test.ts › `\cmd/<value>` keyval targets | unit | PASS |
| 12 | Second group of `key={a}{b}` and nested style values resolve | patterns.test.ts › nested and multi-group values | unit | PASS |
| 13 | Only folders with index.aff + index.dic are languages; an unknown language loads nothing | spell.test.ts › languages | unit | PASS |
| 14 | en-US flags "Helo", "wrld", "tset", "spel" and British "colour"; passes capitalised words and "don't"; suggests "Hello" | spell.test.ts › checking words | unit | PASS |
| 15 | An added word passes now and after a restart (personal word file); other typos stay flagged | spell.test.ts › personal words | unit | PASS |

## Coverage and known gaps

- No coverage tool is set up in this project (`npm test` runs `scripts/run-tests.mjs`); coverage was not measured.
- A1, A4, A6 and A7 are UI and IPC wiring with no pure logic to unit-test; they were verified in the running app only (see the task report).
- Spell check covers only English (US); other languages need their Hunspell files dropped into `resources/dictionaries/<lang>/`.
- Not handled by B1: a family in a later argument than the first; family files outside the defining package's folder; a family with a single installed file; values of an environment's own argument.
- The Ctrl+R reload from Electron's default menu could not be reproduced with injected keys; the default menu was removed as a precaution.

## Spell check fix (after the first live test)

**Finding.** With spell check on and en-US chosen, Chromium stored `"spellcheck":{"dictionaries":["en-US"]}` but downloaded no dictionary, and `webFrame.isWordMisspelled` returned false for every word ("Helo", "qwzxkjv"); `getWordSuggestions("Helo")` returned nothing. Cause: on Windows, Electron checks languages Windows supports with the Windows spell checker, while the renderer's synchronous `isWordMisspelled` only consults Hunspell dictionaries, which are then never loaded (Electron's own spellchecker test skips this check on win32). Starting with `--disable-features=WinUseBrowserSpellChecker` changed nothing.

**Choice.** nspell (pure-JS Hunspell, MIT, 42 KB) with the SCOWL en_US dictionary (dictionary-en 4.0.0, MIT AND BSD, 552 KB) bundled in `resources/dictionaries/en-US`. Rejected: a native module for the Windows spell checker (needs compiling for Electron 45, `npmRebuild` is off, and new native binaries risk Norton flags); hiding the setting.

**RED.** `tests/spell.test.ts` written first; `npm test` failed while building:

```
[UNRESOLVED_IMPORT] Could not resolve '../src/main/spell' in tests/spell.test.ts
```

**GREEN.** `src/main/spell.ts` (`spellLanguages`, `loadSpeller`): 14 checks pass; the dictionary loads in 67 ms. The editor now asks main over IPC (`spell:check`, `spell:suggest`, `spell:add`); added words go to `dictionary.txt` in the app's data folder. Plain text fields keep Chromium's checker.

**Live (profile `sp`, scratch proj-a).** Settings › Editor › Check spelling (language list: en-US; help text says it works offline). Underlines appeared within 0.2 s on exactly "Helo", "wrld", "tset", "spel"; "mispeled" inside an equation, the cite key and the labels were not underlined. The quick-fix menu on "Helo" listed Change to "Hello" / "Help" / "Helot" / "Halo" / "Held" and Add "Helo" to the dictionary; Enter applied "Hello" and its underline went away; undo restored the line. A real mouse click on Add "wrld" to the dictionary removed that underline and wrote "wrld" to the profile's `dictionary.txt`. Turning spell check off cleared all underlines and disabled the language list. `main.tex` on disk unchanged (SHA-1 0445c593…), tab not dirty; profile deleted.
