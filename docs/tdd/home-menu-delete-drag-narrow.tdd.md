# TDD evidence: home-screen menu, permanent delete, multi-select, drag out, narrow window

Date: 2026-12-05. Kallos 0.4.0. Not a git repository, so there are no checkpoint commits; this file is the record.

## Source plan

Inline `/ecc:plan` in the chat session, approved with "Yes, proceed". No `*.plan.md` file.
Approved changes to the request:

- P1: deletes made by people you share a project with still go to the owner's Recycle Bin (`src/main/collab/host.ts`). Everything the user deletes in their own Kallos is permanent.
- P2: "Delete project" refuses drive roots, the user's home, Documents, Desktop and Downloads folders, the app's own folders, and any folder containing one of them. The confirm dialog shows the path and the file count.
- P3: selection is Ctrl+click only. Shift+click ranges and the Delete key were left out.
- P4: every tree drag is a native drag (`webContents.startDrag`). Inside Kallos it moves as before, and Ctrl copies. File Explorer receives a copy.
- P5: the cross-drive move fallback and "Replace" on a name clash now delete permanently too.

Added during the work (same request, "fix the GUI weirdness when the window shrinks"):

- Side panes can shrink in narrow windows, with smaller minimum widths.
- The window's minimum size grows with the UI scale, capped at the screen's work area.

## User journeys

1. As a user on the home screen, I want to right-click a recent project to open it, reveal it, copy its path, remove it from the list, or delete it.
2. As a user, I want Delete in Kallos to remove files for good, not fill my Recycle Bin.
3. As a user, I want to Ctrl+click several files, then delete or drag them together.
4. As a user, I want to drag files out of Kallos into File Explorer and get a copy.
5. As a user, I want the title bar and panes to stay usable when the window is small.

## RED (compile-time)

`tests/files.test.ts` was written first. Running `npm test` failed while building the test bundle:

```
Error: Build failed with 5 errors:
[MISSING_EXPORT] "countFiles" is not exported by "src/main/files.ts".
[MISSING_EXPORT] "deleteBlockReason" is not exported by "src/main/files.ts".
[MISSING_EXPORT] "deleteProject" is not exported by "src/main/files.ts".
[MISSING_EXPORT] "remove" is not exported by "src/main/files.ts".
[MISSING_EXPORT] "shell" is not exported by "tests/stubs/electron.ts".
```

The first four errors are the missing functions. The fifth comes from `files.ts` still calling `shell.trashItem` (the Recycle Bin), which this change removes.

## GREEN (final run)

```
npm run typecheck -> exit 0
npm test          -> "all tests passed", exit 0 (360 checks; files.test.ts 19)
npm run build     -> exit 0
```

## Test specification

| # | What is guaranteed | Test | Type | Result |
|---|---|---|---|---|
| 1 | Drive roots (`C:\`, `D:`) are refused | files.test.ts | unit | PASS |
| 2 | Home, Documents, and any parent of home (`C:\Users`) are refused; case and trailing slashes are ignored | files.test.ts | unit | PASS |
| 3 | A project inside Documents is allowed; a name that only starts like a protected folder is allowed | files.test.ts | unit | PASS |
| 4 | An empty path is refused | files.test.ts | unit | PASS |
| 5 | `remove` deletes a file and a folder with its contents permanently; a missing path is an error | files.test.ts | unit (temp folder) | PASS |
| 6 | `countFiles` counts every file, hidden folders included | files.test.ts | unit | PASS |
| 7 | `deleteProject` refuses a protected folder and leaves it intact; refuses a file; deletes a normal project folder | files.test.ts | unit | PASS |
| 8 | "Replace" on a name clash overwrites the old file (no Recycle Bin) | files.test.ts | unit | PASS |

## Live checks (dev build, throwaway profile `ui`, scratch folders only)

Verified through the automation pipe:

- Home screen, right-click a recent project: Open, Reveal in File Explorer, Copy path, Remove from list, Delete project….
- Home screen, right-click empty space: New project…, Open folder…, Join shared project….
- Delete guard over IPC: home, `C:\Users`, `C:\` and Documents are blocked with a reason. The scratch project is allowed and reports 2 files.
- `deleteProject` on the scratch project removed the folder, and the recent list dropped it.
- Ctrl+click starts from the open file, adds files, and toggles them off. Right-clicking the selection shows "Delete 3 items…" and "Copy paths". A plain click clears the selection and opens the file. A single file's menu shows "Delete…".
- `fs.remove` deleted a scratch file, and the tree updated.
- Title bar on one line (every item 28px tall, no overflow) at 1391, 783, 640, 600 and 540 CSS px. At 783px the chips show icons only. At 640px the Compile label hides too. At 540–600px the file name hides. The right padding follows the real window buttons through `env(titlebar-area-*)`: 127px at 115%, 75px at 204%.
- Panes fit at 783 CSS px (900px window at 115%), with or without the AI panel.

Not verified:

- The native confirm dialogs. Computer-use access was not granted, and the user said they would test deletion themselves.
- Dragging out to File Explorer and in-app native drags. These need a real OS drag (computer-use was denied for the app, and File Explorer was refused). This includes whether `startDrag` returns only when the drag ends, which the in-app drag flag relies on.
- The minimum window size growing with the UI scale. Zoom still worked after the change, but on this screen the work-area cap was already reached at 250%.
- At 640 CSS px with all four panes open (only reachable at very high scales on small screens), the AI panel is still cut off by about 135px.

## Known gaps

- No coverage tool is set up in this repository.
- The release build in `release/win-unpacked` does not include these changes until it is rebuilt.
