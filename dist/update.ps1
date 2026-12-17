# wb-pet updater/launcher.
# 1) If the pet is already running, do nothing.
# 2) If the share folder version differs from local, sync app/ into a staging
#    folder (app.new), verify it, then atomically swap it in. If anything fails
#    the old app/ is kept (rollback), so an interrupted upgrade never leaves a
#    half-copied app behind.
# 3) If the share folder is unreachable, launch the local version as-is.
$ErrorActionPreference = 'SilentlyContinue'
$local = $PSScriptRoot
$exe = Join-Path $local 'runtime\electron.exe'
$app = Join-Path $local 'app'
$stage = Join-Path $local 'app.new'
$old = Join-Path $local 'app.old'
$log = Join-Path $local 'update.log'

function Log($m) {
  try { Add-Content -Path $log -Value ("[" + (Get-Date -Format o) + "] " + $m) -Encoding UTF8 } catch {}
}

# keep update.log small (clear when > 300 KB)
try {
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt 307200)) { Set-Content -Path $log -Value '' }
} catch {}

# make sure the companion listener is alive (covers install/update runs where the
# Startup shortcut only fires at next logon; companion itself invokes this script
# to launch the pet, so skip when a companion process is already present)
function EnsureCompanion {
  try {
    $cp = Join-Path $local 'companion.ps1'
    $other = Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object {
      $_.ProcessId -ne $PID -and $_.CommandLine -like '*wb-pet*' -and $_.CommandLine -like '*companion.ps1*'
    }
    if ((Test-Path $cp) -and -not $other) {
      Start-Process -FilePath 'powershell' -WindowStyle Hidden -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', ('"' + $cp + '"')
      )
    }
  } catch {}
}

EnsureCompanion

# already running? nothing to do
$running = Get-CimInstance Win32_Process -Filter "name='electron.exe'" |
  Where-Object { $_.CommandLine -like '*wb-pet*' }
if ($running) { exit 0 }

# leftover from a previously interrupted upgrade
if (Test-Path $old) { Remove-Item $old -Recurse -Force -ErrorAction SilentlyContinue }

# sync from share when version changed
$shareFile = Join-Path $local 'share.txt'
if (Test-Path $shareFile) {
  $share = (Get-Content $shareFile -Raw).Trim()
  $sv = Join-Path $share 'version.txt'
  if ($share -and (Test-Path $sv)) {
    $remoteVer = (Get-Content $sv -Raw).Trim()
    $lv = Join-Path $local 'version.txt'
    $localVer = ''
    if (Test-Path $lv) { $localVer = (Get-Content $lv -Raw).Trim() }
    if ($remoteVer -and $remoteVer -ne $localVer) {
      Log "update $localVer -> $remoteVer (share: $share)"
      $sa = Join-Path $share 'app'
      if (Test-Path (Join-Path $sa 'main.js')) {
        # 1) stage a full copy in app.new
        if (Test-Path $stage) { Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue }
        robocopy $sa $stage /MIR /XF *.log /NFL /NDL /NJH /NJS /NP | Out-Null
        $rc = $LASTEXITCODE
        $need = @('main.js', 'renderer.mjs', 'stats.mjs', 'chars.mjs', 'index.html', 'preload.cjs')
        $ok = ($rc -le 7)
        foreach ($f in $need) { if (-not (Test-Path (Join-Path $stage $f))) { $ok = $false } }
        if ($ok) {
          # 2) swap: app -> app.old, app.new -> app (rollback on failure)
          $movedOld = $false
          try {
            if (Test-Path $app) {
              Move-Item $app $old -Force -ErrorAction Stop
              $movedOld = $true
            }
            Move-Item $stage $app -Force -ErrorAction Stop
            Set-Content -Path $lv -Value $remoteVer -NoNewline
            Log "app swapped, version -> $remoteVer"
            Remove-Item $old -Recurse -Force -ErrorAction SilentlyContinue
          } catch {
            Log "swap failed: $_"
            # rollback: restore the original app
            if ($movedOld -and -not (Test-Path $app) -and (Test-Path $old)) {
              Move-Item $old $app -Force -ErrorAction SilentlyContinue
              Log "rolled back to previous app"
            }
            if (Test-Path $stage) { Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue }
          }
        } else {
          Log "stage verify failed (rc=$rc), keeping current app"
          if (Test-Path $stage) { Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue }
        }
      }
      # sync the launcher scripts themselves so script fixes ship with new versions
      foreach ($f in @('update.ps1', 'companion.ps1')) {
        $sf = Join-Path (Join-Path $share '_internal') $f
        if (-not (Test-Path $sf)) { $sf = Join-Path $share $f }
        if (Test-Path $sf) {
          try {
            $tmp = Join-Path $local ($f + '.new')
            Copy-Item $sf $tmp -Force
            Move-Item $tmp (Join-Path $local $f) -Force
          } catch { Log "script sync failed: $f" }
        }
      }
      # runtime only synced when missing locally (rarely changes, and it is large)
      $sr = Join-Path $share 'runtime'
      if ((Test-Path (Join-Path $sr 'electron.exe')) -and -not (Test-Path (Join-Path $local 'runtime\electron.exe'))) {
        robocopy $sr (Join-Path $local 'runtime') /E /NFL /NDL /NJH /NJS /NP | Out-Null
        Log "runtime copied"
      }
    }
  }
}

if (Test-Path $exe) {
  Log "launch"
  Start-Process -FilePath $exe -ArgumentList ('"' + $app + '"')
} else {
  Log "error: electron.exe missing at $exe"
}
