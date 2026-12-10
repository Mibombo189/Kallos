# Kallos 1.0.1 Setup: test checklist

Files: `release\1.0.1\Kallos-Setup-1.0.1.exe` and `release\1.0.1\Kallos-1.0.1-win-x64-portable.zip`.

## Read first (this PC)

* Your 0.4.0 copy in `release\win-unpacked` is not touched by Setup, and a full backup is in
  `Desktop\Kallos-backups` (app zip for the second PC, source zip, copy of your app data).
* **The installed 1.0.1 and your 0.4.0 copy share the same data folder, `%APPDATA%\Kallos`**
  (settings, API keys, collaboration identity).
  * On this PC choose **"No, I will use an API key"** on the Local AI page. "Yes" switches the
    shared AI setting to the local model on the first start.
  * **Do not use "Remove everything" on this PC.** It deletes `%APPDATA%\Kallos`, so 0.4.0 would
    lose its settings, API keys and collaboration identity too. Test it on the second PC. To
    undo it here anyway, copy `Desktop\Kallos-backups\appdata-Kallos-0.4.0` back to
    `%APPDATA%\Kallos`.
* 0.4.0 registers `kallos://` links for your account each time it starts, and that wins over
  the installed copy. So on this PC, invitation links keep opening 0.4.0. That is expected.

## 1. Trust the certificate (once per PC, optional)

Without this, everything works, but the permission prompt says "Unknown publisher" and
installed copies refuse updates. **Import the certificate only on your own PCs. A PC that trusts
it accepts anything signed with this key.** In an **administrator** PowerShell:

```powershell
Import-Certificate -FilePath $env:USERPROFILE\.pantheon-signing\pantheon-labs.cer -CertStoreLocation Cert:\LocalMachine\Root
Import-Certificate -FilePath $env:USERPROFILE\.pantheon-signing\pantheon-labs.cer -CertStoreLocation Cert:\LocalMachine\TrustedPublisher
```

On the second PC, copy `pantheon-labs.cer` over and use its path instead. (Never copy the
`.pfx` or `password.xml`: they are the signing key.) If a PC still trusts the certificate used
until December 2026, remove it first: see "Release builds" in the [guide](guide.md#release-builds-developers).

## 2. Fresh install

- [ ] Permission prompt: Kallos icon, "Verified publisher: Pantheon Labs" (after step 1).
- [ ] Welcome page: logo sidebar, text mentions the AI check.
- [ ] Local AI page: the first line is a verdict, the second lists graphics card, memory,
      AVX2 and free space, matching your PC. Neither option is pre-selected; Next without a
      choice shows a message. The API-key option names Settings > AI assistant.
- [ ] Requirements page: your MiKTeX is "Found". The Visual C++ row says Installed, or
      "not needed" if you chose No.
- [ ] License page (GPL), Next works without accepting anything.
- [ ] Shortcuts page: desktop shortcut and pin tip ticked; text about .tex/.bib.
- [ ] Finish page: "Start Kallos" (ticked) and "Open Windows Default apps" (not ticked).
- [ ] Kallos starts; within a few seconds a tip explains how to pin it to the taskbar.

## 3. After installing

- [ ] Start menu: Kallos. Desktop shortcut only if it was ticked.
- [ ] Right-click a `.tex` file > Open with: Kallos is listed and opens the file's folder
      with the file in a tab. Same for `.bib`.
- [ ] Settings > General > Updates says update checks are off (no update server yet).
- [ ] Windows Settings > Apps: "Kallos 1.0.1", publisher Pantheon Labs.

## 4. Run Setup again (maintenance)

- [ ] The first page says "Kallos 1.0.1 is installed" with: Check for updates, Repair
      Kallos 1.0.1, Remove Kallos and everything it saved, Close setup wizard.
- [ ] Check for updates: "No updates were found ... no update server has been set up",
      and the only button is **Close setup wizard**.
- [ ] Repair: goes straight to installing, then Finish; your desktop shortcut state is kept.
- [ ] Close setup wizard: closes.

## 5. Update a PC that has 1.0.0

- [ ] Run the 1.0.1 Setup. The first page says "Kallos 1.0.0 is installed" and "Update to
      Kallos 1.0.1 (included in this setup)" is already chosen.
- [ ] Next goes straight to installing, then Finish. Settings, API keys and the desktop
      shortcut are as before.
- [ ] Help > About says 1.0.1.

## 6. Collaboration between two PCs (both on 1.0.1)

- [ ] Turn collaboration on, and join from the other PC: on both, Settings > Build & TeX shows
      Live preview ticked and greyed out.
- [ ] Typing on one PC updates the PDF on both within a few seconds.
- [ ] Turn collaboration off: on both PCs the setting is back to what it was and can be changed.

## 7. Second PC (no TeX installed)

- [ ] Requirements page offers "Download and install MiKTeX" (ticked). During the install
      the download shows progress, then MiKTeX's own setup opens; Kallos Setup finishes after it.
- [ ] Choose "Yes" for the local AI if the PC check says it runs: if Visual C++ is missing,
      Setup downloads and installs it. On the first start Kallos downloads the model.
- [ ] Remove everything: the list page, then Remove; afterwards these are gone:
      `C:\Program Files\Kallos`, `%APPDATA%\Kallos`, `%LOCALAPPDATA%\Kallos`, the project's
      `.kallos` folder, the Start menu entry and desktop shortcut. Your .tex files stay.

## 8. Portable zip

- [ ] Unzip anywhere, run `Kallos.exe`: it starts with fresh settings and creates a `data`
      folder beside `Kallos.exe`; `%APPDATA%\Kallos` is not changed.
