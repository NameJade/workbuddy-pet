# wb-pet one-time installer for a colleague's PC.
# Copies the pet to %LOCALAPPDATA%\wb-pet, remembers the share folder for
# future auto-updates, creates desktop + Startup shortcuts, and starts it.
param(
  [string]$ShareDir = '',
  [string]$InstallDir = '',
  [switch]$NoShortcut
)
$ErrorActionPreference = 'Stop'

# installer lives in <share>\_internal; share root is its parent folder
$Here = $PSScriptRoot
if (-not $ShareDir) { $ShareDir = (Resolve-Path (Join-Path $Here '..')).Path }
$ShareDir = (Resolve-Path $ShareDir).Path
if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA 'wb-pet' }

$srcApp = Join-Path $ShareDir 'app'
$srcRuntime = Join-Path $ShareDir 'runtime'
if (-not (Test-Path (Join-Path $srcApp 'main.js'))) { Write-Host "ERROR: app\main.js not found in $ShareDir"; exit 1 }
if (-not (Test-Path (Join-Path $srcRuntime 'electron.exe'))) { Write-Host "ERROR: runtime\electron.exe not found in $ShareDir"; exit 1 }

Write-Host "Installing to $InstallDir ..."
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$dstApp = Join-Path $InstallDir 'app'
$dstRuntime = Join-Path $InstallDir 'runtime'
robocopy $srcApp $dstApp /MIR /XF *.log /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -gt 7) { Write-Host "ERROR: copy app failed ($LASTEXITCODE)"; exit 1 }
robocopy $srcRuntime $dstRuntime /E /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -gt 7) { Write-Host "ERROR: copy runtime failed ($LASTEXITCODE)"; exit 1 }

Copy-Item (Join-Path $Here 'update.ps1') $InstallDir -Force
Copy-Item (Join-Path $Here 'companion.ps1') $InstallDir -Force

# remember share folder + current version
Set-Content -Path (Join-Path $InstallDir 'share.txt') -Value $ShareDir -NoNewline
$ver = '1.0.0'
$vf = Join-Path $ShareDir 'version.txt'
if (Test-Path $vf) { $ver = (Get-Content $vf -Raw).Trim() }
Set-Content -Path (Join-Path $InstallDir 'version.txt') -Value $ver -NoNewline

# launch.vbs: runs update.ps1 hidden (used by the desktop shortcut)
$launchVbs = @'
Set sh = CreateObject("WScript.Shell")
p = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\wb-pet\update.ps1"
sh.Run "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & p & """", 0, False
'@
Set-Content -Path (Join-Path $InstallDir 'launch.vbs') -Value $launchVbs -Encoding ASCII

# Startup script: runs companion.ps1 hidden at logon
$startupVbs = @'
Set sh = CreateObject("WScript.Shell")
p = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\wb-pet\companion.ps1"
sh.Run "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & p & """", 0, False
'@

if (-not $NoShortcut) {
  $startupDir = [Environment]::GetFolderPath('Startup')
  Set-Content -Path (Join-Path $startupDir 'wb-pet-companion.vbs') -Value $startupVbs -Encoding ASCII
  Write-Host "Startup entry created"

  # desktop shortcut: WorkBuddy + (zhuo chong) + .lnk  (built from code points, keeps this file ASCII)
  $lnkName = 'WorkBuddy' + [char]0x684C + [char]0x5BA0 + '.lnk'
  $desktop = [Environment]::GetFolderPath('Desktop')
  $lnkPath = Join-Path $desktop $lnkName
  $vbsPath = Join-Path $InstallDir 'launch.vbs'
  # icon: reuse the WorkBuddy app icon (same as the WorkBuddy shortcut); fall back to Electron
  $iconExe = Join-Path $dstRuntime 'electron.exe'
  $iconCands = @(
    'C:\Program Files\WorkBuddy\WorkBuddy.exe',
    'D:\Program Files\WorkBuddy\WorkBuddy.exe',
    (Join-Path $env:LOCALAPPDATA 'Programs\WorkBuddy\WorkBuddy.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'WorkBuddy\WorkBuddy.exe')
  )
  try {
    $wbProc = Get-Process -Name 'WorkBuddy-app','WorkBuddy' -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1
    if ($wbProc) { $iconCands += $wbProc.Path }
  } catch {}
  foreach ($c in $iconCands) { if ($c -and (Test-Path $c)) { $iconExe = $c; break } }
  try {
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut($lnkPath)
    $sc.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
    $sc.Arguments = '"' + $vbsPath + '"'
    $sc.WorkingDirectory = $InstallDir
    $sc.IconLocation = $iconExe + ',0'
    $sc.Description = 'WorkBuddy Desk Pet'
    $sc.Save()
    Write-Host "Desktop shortcut created (icon: $iconExe)"
  } catch {
    Write-Host "WARN: could not create desktop shortcut: $_"
  }
}

# start now (hidden)
Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList ('"' + (Join-Path $InstallDir 'launch.vbs') + '"')

# start companion listener now as well (Startup shortcut also starts it at next logon)
try {
  Start-Process -FilePath 'powershell' -WindowStyle Hidden -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', ('"' + (Join-Path $InstallDir 'companion.ps1') + '"')
  )
} catch {}

Write-Host "Done. Version $ver installed."
