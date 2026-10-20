param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [string]$AppExe = ''
)

# Wait for DouBear to fully exit, then run the installer silently.
# This process is started outside the app (WMI), so it survives app quit.
$log = Join-Path $env:TEMP 'doubear-update.log'
try { "[$(Get-Date -Format o)] helper start: $Installer" | Out-File -Append -Encoding UTF8 $log } catch {}

for ($i = 0; $i -lt 120; $i++) {
  if (-not (Get-Process -Name 'DouBear' -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 500
}
Start-Sleep -Seconds 1

if (-not (Test-Path -LiteralPath $Installer)) {
  try { "[$(Get-Date -Format o)] missing installer" | Out-File -Append -Encoding UTF8 $log } catch {}
  exit 2
}

try {
  $p = Start-Process -FilePath $Installer -ArgumentList '/S' -Wait -PassThru
  if ($p.ExitCode -ne 0) {
    "[$(Get-Date -Format o)] installer exit $($p.ExitCode)" | Out-File -Append -Encoding UTF8 $log
    exit $p.ExitCode
  }
  "[$(Get-Date -Format o)] installer done" | Out-File -Append -Encoding UTF8 $log
  if ($AppExe -and (Test-Path -LiteralPath $AppExe)) {
    "[$(Get-Date -Format o)] relaunch: $AppExe" | Out-File -Append -Encoding UTF8 $log
    Start-Process -FilePath $AppExe
  }
} catch {
  "[$(Get-Date -Format o)] installer error: $($_.Exception.Message)" | Out-File -Append -Encoding UTF8 $log
  exit 3
}
