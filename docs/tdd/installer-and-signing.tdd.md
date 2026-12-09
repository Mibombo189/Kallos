# Installer, signing and updates (Kallos 1.0.0): TDD evidence

Source plan: the approved "package and sign" plan in the session (no plan file). Decisions:
self-signed certificate for now (D1), update address decided later (D2, `.invalid`
placeholder turns checks off), per-machine install (D3), the model is downloaded on the
first start (D4), MiKTeX is downloaded by Setup and checked first (D5), Perl not offered
(D6), "Remove everything" includes project `.kallos` folders and MiKTeX only on request
(D7), version 1.0.0 (D8).

## User journeys

1. As a new user, I run Setup, see "Pantheon Labs" in the permission prompt, learn whether
   my PC can run the local AI, choose it or an API key, and get TeX installed if missing.
2. As a user with Kallos installed, I run Setup again and can check for updates, update or
   repair, remove Kallos with everything it saved, or close.
3. As a user, I double-click a `.tex`/`.bib` file or an invitation link and Kallos opens it.
4. As a user, I get updates in the background and install them when Kallos closes.
5. As a user without installing, I unzip the portable copy and it leaves nothing on the PC.

## Task report

| Task | Test or check | Result |
| --- | --- | --- |
| Files opened from Explorer, second launch | `tests/installation.test.ts` "files opened from Explorer" (7 checks); live dev run: main.tex on the command line opened folder + tab; a second instance handed ch1.tex over and exited 0 | PASS |
| Portable data folder | unit "portable copy" (3); live check of the packaged copy (see below) | PASS |
| Wizard choices on first start | unit "setup wizard choices" (7); live dev run: aiEnabled, provider kallos, setupChoicesDone set; no download when the model exists; pin tip toast 12 s | PASS |
| `.kallos` footprint for "Remove everything" | unit (7); live dev run wrote the project's `.kallos` path | PASS |
| Visual C++ runtime detection | unit (4) | PASS |
| Update gating | unit "background updates" (9); live dev run against a local feed: 1.0.1 found, downloaded, "ready", install on quit started with `--updated /S` | PASS |
| Download checks (`build/kallos-setup.ps1`) | run against the real miktex.org page (file + SHA-256 found), SHA-256 match/mismatch, signer match/mismatch, missing file | PASS |
| Setup wizard compiles | `electron-builder --win` (26.18.0, NSIS warnings are errors): installer and uninstaller built with no warnings | PASS |
| Signing | `Get-AuthenticodeSignature` on all 25 EXE/DLL files in `release\1.0.0\win-unpacked`: 24 signed by Pantheon Labs, all timestamped ("UnknownError" only because the self-signed cert is not trusted on this PC yet); `d3dcompiler_47.dll` keeps Microsoft's signature. Setup, the uninstaller and elevate.exe were signed (build log). Kallos.exe and Setup carry Pantheon Labs version info | PASS |
| Signer check bug found by the packaged files | Windows lists the subject as "O=Pantheon Labs, CN=Pantheon Labs", so the first "starts with CN=Pantheon Labs," check would have rejected Kallos's own updates; now compares the certificate's CN, re-tested (right name 0, wrong name 1) | FIXED |
| Portable zip | unzipped the real zip and started it: `data` folder beside Kallos.exe with its own log, TeX found, `%APPDATA%\Kallos` log unchanged, no uninstaller in the zip | PASS |
| Update files | `latest.yml` (version, path, sha512) and `resources\app-update.yml` (url, `updaterCacheDirName: kallos-updater`, publisherName Pantheon Labs) hold what the wizard and the purge expect | PASS |
| Wizard, UAC prompt, removal | `docs/installer-test-checklist.md` (needs the user: Windows prompts and the installer's registry writes cannot be driven from the agent session) | pending, user |

RED evidence: `npm test` failed on the missing `../src/main/installation` module and exports
before `src/main/installation.ts` existed. GREEN: `npm test` → "all tests passed" (37 new checks).

## Known gaps

* The NSIS pages are checked by compiling (warnings are errors) and by the user checklist;
  there is no automated UI test for them.
* MiKTeX's installer runs with its own wizard (its silent switches are not documented for
  the basic installer), and it is not code-signed: Setup checks it against miktex.org's SHA-256.
* A self-signed certificate is trusted only on PCs where it was imported.
