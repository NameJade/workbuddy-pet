# wb-pet companion: start the pet automatically while WorkBuddy is running.
# Runs hidden at logon (launched by wb-pet-companion.vbs in the Startup folder).
$ErrorActionPreference = 'SilentlyContinue'
$petDir = "$env:USERPROFILE\WorkBuddy\2026-12-14-18-51-33\wb-pet"
$exe = Join-Path $petDir 'runtime\electron.exe'
$app = Join-Path $petDir 'app'
$flag = Join-Path $env:APPDATA 'wb-pet\exit.flag'
$log = Join-Path $petDir 'app\companion.log'

function Log($msg) {
  try { Add-Content -Path $log -Value ("[" + (Get-Date -Format o) + "] " + $msg) -Encoding UTF8 } catch {}
}

# fresh logon: clear the previous clean-exit flag so the pet may start again
if (Test-Path $flag) { Remove-Item $flag -Force }

Log "companion start"

while ($true) {
  $wb = Get-Process -Name 'WorkBuddy-app' -ErrorAction SilentlyContinue
  if ($wb) {
    $pet = Get-CimInstance Win32_Process -Filter "name='electron.exe'" |
      Where-Object { $_.CommandLine -like '*wb-pet*' }
    if (-not $pet -and -not (Test-Path $flag)) {
      Log "WorkBuddy detected, pet not running -> start pet"
      Start-Process -FilePath $exe -ArgumentList ('"' + $app + '"')
    }
  }
  Start-Sleep -Seconds 5
}
