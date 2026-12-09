; Kallos setup wizard. electron-builder (electron-builder.yml nsis.include) puts this file into
; both the installer and the uninstaller build (BUILD_UNINSTALLER is defined for the latter).
; NSIS warnings are errors there, so installer-only code stays out of the uninstaller build.
;
; Pages: Kallos already installed? (check for updates / update or repair / remove everything /
; close)  ->  Welcome  ->  Local AI (PC check, then a clear yes or no)  ->  Requirements (TeX,
; Visual C++ runtime)  ->  License  ->  Shortcuts  ->  Install  ->  Finish.
; build/kallos-setup.ps1 verifies every download (signature or SHA-256) before it is run.

!ifndef BUILD_UNINSTALLER
  !include nsDialogs.nsh
  !include WordFunc.nsh
  !include TextFunc.nsh
  !include FileFunc.nsh

  Var kInstalledVer   ; version already installed, "" if none
  Var kSetupIs        ; this setup against it: 0 same version, 1 newer, 2 older
  Var kMode           ; "" install | update | check | remove | removed
  Var kResult         ; text of the result page
  Var kUpdateFile     ; downloaded, verified newer setup
  Var kBold
  Var kVerdict
  Var kSpecs
  Var kLocalAi        ; yes | no
  Var kTex            ; pdflatex/lualatex found, "" if none
  Var kVcOk           ; 1 when the Visual C++ runtime is installed
  Var kGetTex         ; 1: download and run MiKTeX setup ("" = not decided yet: ticked)
  Var kGetVc          ; 1: download and install the Visual C++ runtime
  Var kDesktop        ; 0: no desktop shortcut
  Var kPin            ; 0: no taskbar tip
  Var kMiktexUninst   ; MiKTeX's uninstall command, "" if MiKTeX is not installed
  Var kC1             ; controls of the page on screen
  Var kC2
  Var kC3
  Var kC4
!endif

!macro customInit
  ReadRegStr $kInstalledVer HKLM "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
  ${If} $kInstalledVer != ""
    ${VersionCompare} "${VERSION}" "$kInstalledVer" $kSetupIs
  ${EndIf}
  InitPluginsDir
  File "/oname=$PLUGINSDIR\kallos-setup.ps1" "${BUILD_RESOURCES_DIR}\kallos-setup.ps1"
!macroend

!macro customWelcomePage
  Page custom kMaintShow kMaintLeave
  Page custom kRemoveShow kRemoveLeave
  Page custom kResultShow kResultLeave
  !define MUI_PAGE_CUSTOMFUNCTION_PRE kSkipPage
  !define MUI_WELCOMEPAGE_TEXT "Setup will install Kallos, a LaTeX editor, on this PC.$\r$\n$\r$\nFirst it checks whether this PC can run Kallos's own AI assistant and asks whether you want it. Then it checks for the programs Kallos needs and offers to install the missing ones.$\r$\n$\r$\nClick Next to continue."
  !insertmacro MUI_PAGE_WELCOME
  Page custom kAiShow kAiLeave
  Page custom kReqShow kReqLeave
  !define MUI_PAGE_CUSTOMFUNCTION_PRE kSkipPage
  !define MUI_LICENSEPAGE_TEXT_BOTTOM "Kallos is free software under the GNU General Public License 3. You do not need to accept it to use Kallos: it gives you the right to share and change the program."
  !define MUI_LICENSEPAGE_BUTTON "$(^NextBtn)"
  !insertmacro MUI_PAGE_LICENSE "${PROJECT_DIR}\LICENSE"
!macroend

!macro customPageAfterChangeDir
  Page custom kOptShow kOptLeave
!macroend

!macro customFinishPage
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "Start Kallos"
  !define MUI_FINISHPAGE_RUN_FUNCTION kStartApp
  !define MUI_FINISHPAGE_SHOWREADME
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "Open Windows Default apps, to choose Kallos for .tex and .bib files"
  !define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION kDefaultApps
  !insertmacro MUI_PAGE_FINISH
!macroend

; kallos://join/... invitation links (texide:// from before the rename). electron-builder
; registers "protocols" only on macOS and Linux.
!macro kProtocol SCHEME
  WriteRegStr HKLM "Software\Classes\${SCHEME}" "" "URL:Kallos invitation"
  WriteRegStr HKLM "Software\Classes\${SCHEME}" "URL Protocol" ""
  WriteRegStr HKLM "Software\Classes\${SCHEME}\DefaultIcon" "" "$appExe,0"
  WriteRegStr HKLM "Software\Classes\${SCHEME}\shell\open\command" "" '"$appExe" "%1"'
!macroend

!macro customInstall
  !insertmacro kProtocol kallos
  !insertmacro kProtocol texide
  ${If} $kDesktop == 0
    Delete "$newDesktopLink"
  ${EndIf}
  ; Silent installs and updates keep what was chosen before.
  ${IfNot} ${Silent}
  ${AndIf} $kMode == ""
    Call kInstallExtras
  ${EndIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKLM "Software\Classes\kallos"
    DeleteRegKey HKLM "Software\Classes\texide"
    ; "Remove everything" in the setup wizard runs this uninstaller with --delete-app-data.
    ${if} ${isDeleteAppData}
      SetShellVarContext current
      Call un.kPurge
      SetShellVarContext all
    ${endif}
  ${endif}
!macroend

; Runs PowerShell on build/kallos-setup.ps1: $0 = exit code (0 = yes), $1 = output.
!macro kPs ARGS
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\kallos-setup.ps1" ${ARGS}'
  Pop $0
  Pop $1
!macroend

!macro kTryTex FILE
  ${If} $kTex == ""
  ${AndIf} ${FileExists} "${FILE}"
    StrCpy $kTex "${FILE}"
  ${EndIf}
!macroend

; Functions come last: they use variables electron-builder declares after this file is included.
!macro customHeader
!ifndef BUILD_UNINSTALLER

Function kBoldFont   ; $0 = control
  ${If} $kBold == ""
    CreateFont $kBold "$(^Font)" "$(^FontSize)" 700
  ${EndIf}
  SendMessage $0 ${WM_SETFONT} $kBold 1
FunctionEnd

Function kSkipPage
  ${If} $kMode != ""
  ${OrIf} ${isUpdated}
    Abort
  ${EndIf}
FunctionEnd

; ---- Kallos already installed ----

Function kMaintShow
  ${If} $kInstalledVer == ""
  ${OrIf} ${isUpdated}
    Abort
  ${EndIf}
  StrCpy $kMode ""
  StrCpy $kUpdateFile ""
  StrCpy $kC2 ""
  !insertmacro MUI_HEADER_TEXT "Kallos $kInstalledVer is installed" "What would you like to do?"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateRadioButton} 0 0 100% 12u "Check for updates"
  Pop $kC1
  ${NSD_CreateLabel} 12u 13u 288u 10u "Look for a newer Kallos online and install it."
  Pop $0
  ${If} $kSetupIs == 0
    StrCpy $2 "Repair Kallos ${VERSION}"
    StrCpy $3 "Install the version in this setup again. Your settings and documents stay."
  ${Else}
    StrCpy $2 "Update to Kallos ${VERSION} (included in this setup)"
    StrCpy $3 "Replace Kallos $kInstalledVer. Your settings and documents stay."
  ${EndIf}
  ${If} $kSetupIs != 2
    ${NSD_CreateRadioButton} 0 30u 100% 12u "$2"
    Pop $kC2
    ${NSD_CreateLabel} 12u 43u 288u 10u "$3"
    Pop $0
  ${EndIf}
  ${NSD_CreateRadioButton} 0 60u 100% 12u "Remove Kallos and everything it saved"
  Pop $kC3
  ${NSD_CreateLabel} 12u 73u 288u 18u "Delete Kallos with its settings, API keys, AI model, caches, backups and temporary files. Your documents stay."
  Pop $0
  ${NSD_CreateRadioButton} 0 98u 100% 12u "Close setup wizard"
  Pop $kC4
  ${NSD_CreateLabel} 12u 111u 288u 10u "Leave everything as it is."
  Pop $0
  ${If} $kSetupIs == 1
    ${NSD_Check} $kC2
  ${Else}
    ${NSD_Check} $kC1
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function kMaintLeave
  ${NSD_GetState} $kC4 $0
  ${If} $0 == ${BST_CHECKED}
    Quit
  ${EndIf}
  ${NSD_GetState} $kC3 $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $kMode "remove"
    Return
  ${EndIf}
  ${If} $kC2 != ""
    ${NSD_GetState} $kC2 $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $kMode "update"
      ; keep the desktop shortcut as it is now
      ${If} ${FileExists} "$DESKTOP\${SHORTCUT_NAME}.lnk"
        StrCpy $kDesktop 1
      ${Else}
        StrCpy $kDesktop 0
      ${EndIf}
      Return
    ${EndIf}
  ${EndIf}
  StrCpy $kMode "check"
  Call kCheckUpdates
FunctionEnd

; The update address is the one electron-updater uses (resources\app-update.yml); the
; feed is electron-builder's latest.yml. Sets $kResult, and $kUpdateFile when a newer
; setup was downloaded and is signed by Pantheon Labs.
Function kCheckUpdates
  StrCpy $kResult ""
  ${ConfigRead} "$INSTDIR\resources\app-update.yml" "url: " $R0
  ClearErrors
  ${WordFind} "$R0" ".invalid" "E+1{" $0
  ${If} $R0 == ""
  ${OrIfNot} ${Errors}
    StrCpy $kResult "No updates were found.$\r$\n$\r$\nKallos $kInstalledVer is installed, and no update server has been set up for Kallos yet."
    Return
  ${EndIf}
  StrCpy $0 $R0 1 -1
  ${If} $0 != "/"
    StrCpy $R0 "$R0/"
  ${EndIf}
  inetc::get /SILENT "$R0latest.yml" "$PLUGINSDIR\latest.yml" /END
  Pop $0
  ${If} $0 != "OK"
    StrCpy $kResult "Setup could not reach the update server ($0).$\r$\n$\r$\nCheck the internet connection and try again."
    Return
  ${EndIf}
  ${ConfigRead} "$PLUGINSDIR\latest.yml" "version: " $R1
  ${ConfigRead} "$PLUGINSDIR\latest.yml" "path: " $R2
  ${If} $R1 == ""
  ${OrIf} $R2 == ""
    StrCpy $kResult "The update server sent an answer Setup does not understand. No update was installed."
    Return
  ${EndIf}
  ${VersionCompare} "$R1" "$kInstalledVer" $0
  ${If} $0 != 1
    StrCpy $kResult "No updates were found.$\r$\n$\r$\nYou have the latest version of Kallos ($kInstalledVer)."
    Return
  ${EndIf}
  CreateDirectory "$TEMP\kallos-update"
  StrCpy $R3 "$TEMP\kallos-update\$R2"
  inetc::get /POPUP "" /CAPTION "Downloading Kallos $R1" "$R0$R2" "$R3" /END
  Pop $0
  ${If} $0 != "OK"
    StrCpy $kResult "Kallos $R1 is available, but the download failed ($0).$\r$\n$\r$\nTry again later."
    Return
  ${EndIf}
  !insertmacro kPs 'signer "$R3" "Pantheon Labs"'
  ${If} $0 != 0
    Delete "$R3"
    StrCpy $kResult "Kallos $R1 was downloaded, but it is not signed by Pantheon Labs, so Setup deleted it without running it."
    Return
  ${EndIf}
  CopyFiles /SILENT "$PLUGINSDIR\kallos-setup.ps1" "$TEMP\kallos-update"
  StrCpy $kUpdateFile $R3
  StrCpy $kResult "Kallos $R1 is ready to install (you have $kInstalledVer). It was downloaded and its signature checked.$\r$\n$\r$\nSave your work in Kallos, then click Install update. This window closes, the update installs by itself and Kallos starts again."
FunctionEnd

Function kRemoveShow
  ${If} $kMode != "remove"
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "Remove Kallos and everything it saved" "Read the list, then click Remove."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 86u "Setup will delete:$\r$\n   -  Kallos itself ($INSTDIR)$\r$\n   -  Settings, API keys, chat memory, logs and caches of every Kallos profile$\r$\n   -  The local AI model$\r$\n   -  Downloaded updates, previews and temporary build files$\r$\n   -  The .kallos notes folders Kallos made inside your projects$\r$\n$\r$\nYour own documents (.tex, .bib, PDF, images) stay. Kallos is closed if it is running."
  Pop $0
  StrCpy $kC1 ""
  ReadRegStr $kMiktexUninst HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MiKTeX" "UninstallString"
  ${If} $kMiktexUninst == ""
    ReadRegStr $kMiktexUninst HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\MiKTeX" "UninstallString"
  ${EndIf}
  ${If} $kMiktexUninst != ""
    ${NSD_CreateCheckbox} 0 92u 100% 12u "Also remove MiKTeX (other programs may use it)"
    Pop $kC1
    ${NSD_CreateLabel} 12u 105u 288u 18u "MiKTeX's own console opens on its clean-up page, where you finish removing it."
    Pop $0
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:Remove"
  nsDialogs::Show
FunctionEnd

Function kRemoveLeave
  StrCpy $R1 0
  ${If} $kC1 != ""
    ${NSD_GetState} $kC1 $R1
  ${EndIf}
  ; Run a copy of the uninstaller, as electron-builder does for updates, so the folder can go too.
  CopyFiles /SILENT "$INSTDIR\${UNINSTALL_FILENAME}" "$PLUGINSDIR\kallos-uninstall.exe"
  ExecWait '"$PLUGINSDIR\kallos-uninstall.exe" /S /allusers --delete-app-data _?=$INSTDIR' $R0
  RMDir "$INSTDIR"
  ${If} $R0 == 0
    StrCpy $kResult "Kallos was removed from this PC, with its settings, API keys, AI model, caches, backups and temporary files."
  ${Else}
    StrCpy $kResult "The removal did not finish (code $R0). Close Kallos if it is open and run Setup again."
  ${EndIf}
  ${If} $R1 == ${BST_CHECKED}
    ; "C:\...\miktex-console.exe --start-page cleanup": program, then arguments
    ${WordFind} "$kMiktexUninst" " --" "+1{" $2
    StrCpy $3 ""
    ${If} $2 != $kMiktexUninst
      ${WordFind} "$kMiktexUninst" " --" "+1}" $3
      StrCpy $3 "--$3"
    ${EndIf}
    StrCpy $4 $2 1
    ${If} $4 == '"'
      StrCpy $2 $2 -1 1
    ${EndIf}
    ${StdUtils.ExecShellAsUser} $0 "$2" "open" "$3"
    StrCpy $kResult "$kResult$\r$\n$\r$\nMiKTeX's console is open on its clean-up page: finish removing MiKTeX there."
  ${EndIf}
  StrCpy $kMode "removed"
FunctionEnd

Function kResultShow
  ${If} $kMode != "check"
  ${AndIf} $kMode != "removed"
    Abort
  ${EndIf}
  ${If} $kMode == "check"
    !insertmacro MUI_HEADER_TEXT "Updates" "Setup looked for a newer Kallos."
  ${Else}
    !insertmacro MUI_HEADER_TEXT "Remove Kallos" "Done."
  ${EndIf}
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 100% "$kResult"
  Pop $0
  GetDlgItem $0 $HWNDPARENT 1
  ${If} $kUpdateFile != ""
    SendMessage $0 ${WM_SETTEXT} 0 "STR:Install update"
  ${Else}
    SendMessage $0 ${WM_SETTEXT} 0 "STR:Close setup wizard"
    GetDlgItem $0 $HWNDPARENT 2
    ShowWindow $0 ${SW_HIDE}
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 3
  ShowWindow $0 ${SW_HIDE}
  nsDialogs::Show
FunctionEnd

Function kResultLeave
  ${If} $kUpdateFile != ""
    ; Only one Kallos setup can run at a time: the update starts once this window is gone.
    System::Call 'kernel32::GetCurrentProcessId() i .r0'
    Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$TEMP\kallos-update\kallos-setup.ps1" update $0 "$kUpdateFile"'
  ${EndIf}
  Quit
FunctionEnd

; ---- Local AI: PC check, then the choice ----

; Memory, AVX2, the graphics card with the most memory and free disk space.
; The model needs about 4.6 GB of graphics memory at 16k context (src/main/localAi.ts).
Function kPcCheck
  System::Alloc 64
  Pop $2
  System::Call "*$2(i 64)"
  System::Call "kernel32::GlobalMemoryStatusEx(p r2)"
  System::Call "*$2(i, i, l .r0)"
  System::Free $2
  System::Int64Op $0 + 1073741823
  Pop $0
  System::Int64Op $0 / 1073741824
  Pop $R0
  System::Call "kernel32::IsProcessorFeaturePresent(i 40) i .R1"
  StrCpy $R2 ""
  StrCpy $R3 0
  StrCpy $2 0
  ${Do}
    IntFmt $3 "%04d" $2
    StrCpy $4 "SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\$3"
    ReadRegStr $5 HKLM "$4" "DriverDesc"
    ${If} $5 != ""
      StrCpy $6 0
      System::Call "advapi32::RegGetValueW(p 0x80000002, t r4, t 'HardwareInformation.qwMemorySize', i 0x48, p 0, *l .r6, *i 8) i .r7"
      ${If} $7 != 0
        ReadRegDWORD $6 HKLM "$4" "HardwareInformation.MemorySize"
        ${IfThen} $6 == "" ${|} StrCpy $6 0 ${|}
      ${EndIf}
      System::Int64Op $6 / 1048576
      Pop $6
      ${If} $6 > $R3
        StrCpy $R3 $6
        StrCpy $R2 $5
      ${EndIf}
    ${EndIf}
    IntOp $2 $2 + 1
  ${LoopUntil} $2 > 9
  ReadEnvStr $0 LOCALAPPDATA
  StrCpy $0 $0 3
  ${DriveSpace} "$0" "/D=F /S=M" $R4
  IntOp $R5 $R4 / 1024

  ${If} $R3 >= 6144
    StrCpy $kVerdict "This PC can run the local AI smoothly, on its graphics card."
  ${ElseIf} $R1 == 1
  ${AndIf} $R0 >= 16
    StrCpy $kVerdict "This PC can run the local AI on its processor. Answers come more slowly."
  ${Else}
    StrCpy $kVerdict "The local AI is not recommended on this PC: it would be very slow."
  ${EndIf}
  ${If} $R2 == ""
    StrCpy $R2 "none found"
  ${ElseIf} $R3 >= 1024
    IntOp $R3 $R3 + 512
    IntOp $R3 $R3 / 1024
    StrCpy $R2 "$R2, $R3 GB"
  ${Else}
    StrCpy $R2 "$R2, $R3 MB"
  ${EndIf}
  ${If} $R1 == 1
    StrCpy $R1 "yes"
  ${Else}
    StrCpy $R1 "no"
  ${EndIf}
  StrCpy $kSpecs "Graphics card: $R2.   Memory: $R0 GB.   AVX2: $R1.   Free space: $R5 GB."
  ${If} $R4 < 5120
    StrCpy $kSpecs "$kSpecs  The model needs about 4 GB of free space."
  ${EndIf}
FunctionEnd

Function kAiShow
  ${If} $kMode != ""
  ${OrIf} ${isUpdated}
    Abort
  ${EndIf}
  ${If} $kVerdict == ""
    Call kPcCheck
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "Local AI assistant" "Install Kallos's own AI model, or use an API key instead?"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 10u "$kVerdict"
  Pop $0
  Call kBoldFont
  ${NSD_CreateLabel} 0 11u 100% 18u "$kSpecs"
  Pop $0
  ${NSD_CreateRadioButton} 0 36u 100% 12u "Yes, install the local AI model"
  Pop $kC1
  StrCpy $0 $kC1
  Call kBoldFont
  ${NSD_CreateLabel} 13u 49u 287u 18u "About 3.5 GB, downloaded the first time Kallos starts. It works offline and your documents never leave this PC."
  Pop $0
  ${NSD_CreateRadioButton} 0 74u 100% 12u "No, I will use an API key instead"
  Pop $kC2
  StrCpy $0 $kC2
  Call kBoldFont
  ${NSD_CreateLabel} 13u 87u 287u 26u "Kallos can use Claude, ChatGPT, Gemini and other AI services with your own API key: Settings > AI assistant. You can still install the local model there later."
  Pop $0
  ${If} $kLocalAi == "yes"
    ${NSD_Check} $kC1
  ${ElseIf} $kLocalAi == "no"
    ${NSD_Check} $kC2
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function kAiLeave
  ${NSD_GetState} $kC1 $0
  ${NSD_GetState} $kC2 $1
  ${If} $0 == ${BST_CHECKED}
    StrCpy $kLocalAi "yes"
  ${ElseIf} $1 == ${BST_CHECKED}
    StrCpy $kLocalAi "no"
  ${Else}
    MessageBox MB_ICONINFORMATION|MB_OK "Please choose whether to install the local AI model, or to use an API key instead."
    Abort
  ${EndIf}
FunctionEnd

; ---- Requirements ----

; The same places Kallos looks (src/main/tex.ts candidateBinDirs).
Function kFindTex
  StrCpy $kTex ""
  SearchPath $kTex "pdflatex.exe"
  ${If} $kTex == ""
    SearchPath $kTex "lualatex.exe"
  ${EndIf}
  ReadEnvStr $0 LOCALAPPDATA
  !insertmacro kTryTex "$0\Programs\MiKTeX\miktex\bin\x64\pdflatex.exe"
  !insertmacro kTryTex "$PROGRAMFILES64\MiKTeX\miktex\bin\x64\pdflatex.exe"
  FindFirst $1 $2 "C:\texlive\*"
  ${DoWhile} $2 != ""
    !insertmacro kTryTex "C:\texlive\$2\bin\windows\pdflatex.exe"
    !insertmacro kTryTex "C:\texlive\$2\bin\win32\pdflatex.exe"
    FindNext $1 $2
  ${Loop}
  FindClose $1
FunctionEnd

Function kReqShow
  ${If} $kMode != ""
  ${OrIf} ${isUpdated}
    Abort
  ${EndIf}
  Call kFindTex
  StrCpy $kVcOk 0
  ${If} ${FileExists} "$WINDIR\Sysnative\msvcp140.dll"
  ${AndIf} ${FileExists} "$WINDIR\Sysnative\vcruntime140.dll"
  ${AndIf} ${FileExists} "$WINDIR\Sysnative\vcruntime140_1.dll"
    StrCpy $kVcOk 1
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "What Kallos needs" "Setup checked this PC for the programs Kallos works with."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 10u "TeX distribution: turns your documents into PDF"
  Pop $0
  Call kBoldFont
  ${If} $kTex != ""
    ${NSD_CreateLabel} 13u 12u 287u 18u "Found: $kTex"
    Pop $0
  ${Else}
    ${NSD_CreateCheckbox} 13u 12u 287u 12u "Download and install MiKTeX (about 150 MB, from miktex.org)"
    Pop $kC1
    ${If} $kGetTex != 0
      ${NSD_Check} $kC1
    ${EndIf}
    ${NSD_CreateLabel} 25u 26u 275u 26u "None found on this PC. Without one, Kallos edits documents but cannot build PDFs. MiKTeX's own setup opens after the download; its default choices are fine."
    Pop $0
  ${EndIf}
  ${NSD_CreateLabel} 0 62u 100% 10u "Microsoft Visual C++ Runtime: needed by the local AI"
  Pop $0
  Call kBoldFont
  ${If} $kVcOk == 1
    ${NSD_CreateLabel} 13u 74u 287u 10u "Installed."
    Pop $0
  ${ElseIf} $kLocalAi == "no"
    ${NSD_CreateLabel} 13u 74u 287u 18u "Not installed, and not needed: you chose not to install the local AI."
    Pop $0
  ${Else}
    ${NSD_CreateCheckbox} 13u 74u 287u 12u "Download and install it from Microsoft (about 25 MB)"
    Pop $kC2
    ${If} $kGetVc != 0
      ${NSD_Check} $kC2
    ${EndIf}
    ${NSD_CreateLabel} 25u 88u 275u 18u "Not installed. Without it the local AI cannot start."
    Pop $0
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function kReqLeave
  StrCpy $kGetTex 0
  ${If} $kTex == ""
    ${NSD_GetState} $kC1 $kGetTex
  ${EndIf}
  StrCpy $kGetVc 0
  ${If} $kVcOk != 1
  ${AndIf} $kLocalAi == "yes"
    ${NSD_GetState} $kC2 $kGetVc
  ${EndIf}
FunctionEnd

; ---- Shortcuts ----

Function kOptShow
  ${If} $kMode != ""
  ${OrIf} ${isUpdated}
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "Shortcuts and files" "Choose how you start Kallos."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateCheckbox} 0 0 100% 12u "Create a desktop shortcut"
  Pop $kC1
  ${If} $kDesktop != 0
    ${NSD_Check} $kC1
  ${EndIf}
  ${NSD_CreateCheckbox} 0 22u 100% 12u "Show me how to pin Kallos to the taskbar"
  Pop $kC2
  ${If} $kPin != 0
    ${NSD_Check} $kC2
  ${EndIf}
  ${NSD_CreateLabel} 13u 35u 287u 18u "Windows lets only you pin programs, so Kallos shows a short tip the first time it starts."
  Pop $0
  ${NSD_CreateLabel} 0 64u 100% 10u ".tex and .bib files"
  Pop $0
  Call kBoldFont
  ${NSD_CreateLabel} 13u 76u 287u 34u "They open with Kallos. If another editor already opens them, Windows keeps that choice: you can change it at the end of Setup, in Windows Default apps."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function kOptLeave
  ${NSD_GetState} $kC1 $kDesktop
  ${NSD_GetState} $kC2 $kPin
FunctionEnd

; ---- Install ----

; The wizard's choices for the first start (src/main/installation.ts parseChoices), then
; the requirements that were ticked.
Function kInstallExtras
  StrCpy $0 "yes"
  ${If} $kPin == 0
    StrCpy $0 "no"
  ${EndIf}
  StrCpy $1 "no"
  ${If} $kLocalAi == "yes"
    StrCpy $1 "yes"
  ${EndIf}
  FileOpen $2 "$INSTDIR\resources\installer-choices.ini" w
  FileWrite $2 "localAi=$1$\r$\npinTaskbar=$0$\r$\n"
  FileClose $2
  ${If} $kGetVc == 1
    Call kInstallVc
  ${EndIf}
  ${If} $kGetTex == 1
    Call kInstallMiktex
  ${EndIf}
FunctionEnd

Function kInstallVc
  DetailPrint "Downloading the Microsoft Visual C++ Runtime..."
  inetc::get /CAPTION "Microsoft Visual C++ Runtime" "https://aka.ms/vs/17/release/vc_redist.x64.exe" "$PLUGINSDIR\vc_redist.x64.exe" /END
  Pop $0
  ${If} $0 != "OK"
    MessageBox MB_ICONEXCLAMATION|MB_OK "The Visual C++ Runtime could not be downloaded ($0).$\r$\n$\r$\nThe local AI needs it. Install it later from https://aka.ms/vs/17/release/vc_redist.x64.exe" /SD IDOK
    Return
  ${EndIf}
  !insertmacro kPs 'signer "$PLUGINSDIR\vc_redist.x64.exe" "Microsoft Corporation"'
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION|MB_OK "The downloaded Visual C++ Runtime is not signed by Microsoft, so Setup did not run it.$\r$\n$\r$\nInstall it later from https://aka.ms/vs/17/release/vc_redist.x64.exe" /SD IDOK
    Return
  ${EndIf}
  DetailPrint "Installing the Microsoft Visual C++ Runtime..."
  ExecWait '"$PLUGINSDIR\vc_redist.x64.exe" /install /quiet /norestart' $0
  ; 3010: done, restart later. 1638: a newer version is already there.
  ${If} $0 != 0
  ${AndIf} $0 != 3010
  ${AndIf} $0 != 1638
    MessageBox MB_ICONEXCLAMATION|MB_OK "The Visual C++ Runtime setup ended with code $0. The local AI may not start until it is installed." /SD IDOK
  ${EndIf}
FunctionEnd

; MiKTeX's installer is not code-signed; miktex.org publishes its SHA-256 next to the download.
Function kInstallMiktex
  DetailPrint "Looking up the latest MiKTeX..."
  inetc::get /SILENT "https://miktex.org/download" "$PLUGINSDIR\miktex.html" /END
  Pop $0
  ${If} $0 == "OK"
    !insertmacro kPs 'miktex "$PLUGINSDIR\miktex.html"'
  ${EndIf}
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION|MB_OK "Setup could not find the MiKTeX download.$\r$\n$\r$\nInstall MiKTeX later from https://miktex.org/download" /SD IDOK
    Return
  ${EndIf}
  ${WordFind} "$1" " " "+1" $2
  ${WordFind} "$1" " " "+2" $3
  StrCpy $3 $3 64
  DetailPrint "Downloading $2..."
  inetc::get /CAPTION "MiKTeX" "https://miktex.org/download/ctan/systems/win32/miktex/setup/windows-x64/$2" "$PLUGINSDIR\$2" /END
  Pop $0
  ${If} $0 != "OK"
    MessageBox MB_ICONEXCLAMATION|MB_OK "MiKTeX could not be downloaded ($0).$\r$\n$\r$\nInstall it later from https://miktex.org/download" /SD IDOK
    Return
  ${EndIf}
  !insertmacro kPs 'sha256 "$PLUGINSDIR\$2" $3'
  ${If} $0 != 0
    Delete "$PLUGINSDIR\$2"
    MessageBox MB_ICONEXCLAMATION|MB_OK "The MiKTeX download does not match the checksum published on miktex.org, so Setup did not run it.$\r$\n$\r$\nInstall MiKTeX later from https://miktex.org/download" /SD IDOK
    Return
  ${EndIf}
  DetailPrint "MiKTeX setup is open in its own window. Kallos Setup continues when it closes."
  ExecWait '"$PLUGINSDIR\$2"' $0
  DetailPrint "MiKTeX setup finished (code $0)."
FunctionEnd

; ---- Finish ----

Function kStartApp
  ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
FunctionEnd

Function kDefaultApps
  ExecShell "open" "ms-settings:defaultapps"
FunctionEnd

!else

; ---- "Remove everything" (uninstaller with --delete-app-data) ----

Function un.kPurge
  StrCpy $R5 "Kallos"
  Call un.kPurgeProfiles
  StrCpy $R5 "Kallos-*"
  Call un.kPurgeProfiles
  StrCpy $R5 "TeXIDE*"
  Call un.kPurgeProfiles
  RMDir /r "$LOCALAPPDATA\Kallos"
  RMDir /r "$LOCALAPPDATA\kallos-updater"
  RMDir /r "$TEMP\kallos-preview"
  RMDir /r "$TEMP\kallos-install"
  RMDir /r "$TEMP\kallos-update"
  RMDir /r "$TEMP\texide-recovery"
  ; kallos:// registered by Kallos 0.4 and development builds
  DeleteRegKey HKCU "Software\Classes\kallos"
  DeleteRegKey HKCU "Software\Classes\texide"
FunctionEnd

; Each profile folder in %APPDATA% matching $R5: first the project ".kallos" folders listed
; in its footprint.txt (UTF-16LE, src/main/index.ts recordFootprint), then the folder itself.
Function un.kPurgeProfiles
  FindFirst $R6 $R7 "$APPDATA\$R5"
  ${DoWhile} $R7 != ""
    ${If} ${FileExists} "$APPDATA\$R7\*.*"
      ClearErrors
      FileOpen $R8 "$APPDATA\$R7\footprint.txt" r
      ${IfNot} ${Errors}
        ${Do}
          ClearErrors
          FileReadUTF16LE $R8 $R9
          ${If} ${Errors}
            ${ExitDo}
          ${EndIf}
          ${Do}
            StrCpy $R4 $R9 1 -1
            ${If} $R4 == "$\r"
            ${OrIf} $R4 == "$\n"
              StrCpy $R9 $R9 -1
            ${Else}
              ${ExitDo}
            ${EndIf}
          ${Loop}
          ; only absolute paths (C:\... or \\server\...) of folders named .kallos
          StrCpy $R4 $R9 "" -8
          StrCpy $R3 $R9 2 1
          StrCpy $R2 $R9 2
          ${If} $R4 == "\.kallos"
            ${If} $R3 == ":\"
            ${OrIf} $R2 == "\\"
              RMDir /r "$R9"
            ${EndIf}
          ${EndIf}
        ${Loop}
        FileClose $R8
      ${EndIf}
      RMDir /r "$APPDATA\$R7"
    ${EndIf}
    FindNext $R6 $R7
  ${Loop}
  FindClose $R6
FunctionEnd

!endif
!macroend
