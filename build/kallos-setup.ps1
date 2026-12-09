# Checks for the Kallos setup wizard (build/installer.nsh). The wizard downloads files
# itself; this script only reads and verifies them, so nothing runs that was not checked.
# Exit code 0 means yes / found.
param([string]$Cmd, [string]$A, [string]$B)
$ErrorActionPreference = 'Stop'

# Valid signature whose certificate is issued to $Name (its CN; Windows lists subject parts in any order).
function Test-Signer([string]$File, [string]$Name) {
  $s = Get-AuthenticodeSignature -LiteralPath $File
  return $s.Status -eq 'Valid' -and $s.SignerCertificate.GetNameInfo('SimpleName', $false) -eq $Name
}

try {
  switch ($Cmd) {
    # miktex.org/download (saved to $A) lists the basic installer with its SHA-256: print "file hash".
    'miktex' {
      $html = Get-Content -LiteralPath $A -Raw
      if ($html -match '>\s*(basic-miktex-[0-9.]+-x64\.exe)\s*<[\s\S]*?SHA-256:\s*</div>\s*<div[^>]*>\s*([0-9a-fA-F]{64})') {
        "$($Matches[1]) $($Matches[2])"
        exit 0
      }
    }
    # The file $A has the SHA-256 $B.
    'sha256' { if ((Get-FileHash -Algorithm SHA256 -LiteralPath $A).Hash -eq $B) { exit 0 } }
    # The file $A carries a valid signature issued to $B, e.g. "Microsoft Corporation".
    'signer' { if (Test-Signer $A $B) { exit 0 } }
    # Started hidden when the wizard closes ($A = its process id): install the downloaded
    # update $B silently once the wizard is gone, start Kallos, then delete the download.
    'update' {
      Wait-Process -Id ([int]$A) -ErrorAction SilentlyContinue
      if (Test-Signer $B 'Pantheon Labs') {
        Start-Process -FilePath $B -ArgumentList '--updated', '--force-run', '/S' -Wait
      }
      Remove-Item -LiteralPath (Split-Path -Parent $B) -Recurse -Force -ErrorAction SilentlyContinue
      exit 0
    }
  }
} catch {
  Write-Output $_.Exception.Message
}
exit 1
