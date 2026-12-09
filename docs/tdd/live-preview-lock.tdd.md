# Live preview locked on while collaborating (Kallos 1.0.1): TDD evidence

Source plan: the approved plan in the session (no plan file), "full plan".

## User journeys

1. As the owner, I turn collaboration on and live preview is on and locked until I turn it off.
2. As a collaborator (read-only too), the same from joining until I leave or am disconnected,
   also while the owner is offline for a moment.
3. As anyone, I get my own earlier setting back, unlocked, when collaboration ends.
4. As anyone in a session, my PDF follows everyone's edits, also in files I do not have open.

## How it works

The saved setting is never changed. Live preview runs if the setting is on or a session is open
(`livePreviewOn`), so there is nothing to restore and a crash cannot leave it stuck on.

## Task report

| Task | Test or check | Result |
| --- | --- | --- |
| Lock rule | `tests/livepreview.test.ts` (3 checks). Live: checkbox and Build menu item ticked and greyed out on both sides, a click changes nothing, saved setting stays off, delay stays editable | PASS |
| Restore and unlock | Live, setting off before: off and unlocked on both sides afterwards, typing starts no build. Live, setting on before: still on afterwards. `livePreview` in `settings.json` never changed during a session | PASS |
| Owner offline for a moment | Live: collaborator in "waiting" stays locked, then reconnects | PASS |
| No TeX on a collaborator's PC | Live with TeX reported as missing: no build, no message, Settings not opened; F5 detects TeX again as before | PASS |
| Edits in files that are not open | `tests/livepreview.test.ts` "collaborator" (4 checks, real encrypted channel over 127.0.0.1). Live, both directions: PDF text checked with pdftotext on both sides | PASS |
| Quiet automatic builds | Live: a failed automatic build opens no panel and shows no message; F5 on the same text does both | PASS |
| At least every 5 s | unit (4). Live: 14 s of typing without a pause gave builds 5.0 s apart on both sides, with the text typed so far, also for a file the owner did not have open | PASS |
| One build at a time | unit (7): overlapping requests merge, a full build is never downgraded, its caller gets its result, a crash does not block the next one. Live: the AI's compile tool asked during an automatic build and got its own full result | PASS |
| Text typed just before the session ends | Found during testing, older than this change: text typed in a file the owner did not have open was lost if the owner turned collaboration off before a 0.7 s pause (live before the fix: 0 of the typed letters on disk). Live after the fix: all received letters on disk, for switching off and for closing Kallos | FIXED |
| Setup wizard | The update option said "Install the version in this setup again", which is only right for Repair. Compiled without warnings | CHANGED |
| Package | 1.0.1: 26 files signed by Pantheon Labs and timestamped, `d3dcompiler_47.dll` keeps the signature of Microsoft. The portable zip was unzipped and started (log: "start v1.0.1", TeX found, own `data` folder). 0.4.0 and 1.0.0 have the same SHA-256 as before the build | PASS |

RED evidence: `npm test` first failed on the missing `livePreview` module. After the rules and the
queue were written, it failed on "an edit in a file that is not open is reported once it is on
disk". GREEN: `npm test` prints "all tests passed".

Live runs: two development copies on one PC, throwaway profiles, server bound to 127.0.0.1. The
profiles were deleted afterwards.

## Known gaps

* Not tested between two real PCs, and not with more than one collaborator.
* "Update to Kallos 1.0.1" in the wizard has not been run (Windows prompts are the user's to
  test): `docs/installer-test-checklist.md`, section 5.
* Live preview builds are one pass, as before. New citations appear after a full build (F5 or
  save).
* No coverage tool is set up in this project. The rules are covered by unit tests, the wiring in
  the editor, the menus and the session by the live runs.
