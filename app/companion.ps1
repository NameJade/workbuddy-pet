# wb-pet companion: while WorkBuddy is running, make sure the pet is running.
# Started hidden at logon by the Startup shortcut (wb-pet-companion.vbs).
$ErrorActionPreference = 'SilentlyContinue'
$local = $PSScriptRoot

# single instance: exit if another companion is already listening
$other = Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object {
  $_.ProcessId -ne $PID -and $_.CommandLine -like '*wb-pet*' -and $_.CommandLine -like '*companion.ps1*'
}
if ($other) { exit 0 }
$updater = Join-Path $local 'update.ps1'
$flag = Join-Path $env:APPDATA 'wb-pet\exit.flag'
$cfgPath = Join-Path $env:APPDATA 'wb-pet\config.json'
$log = Join-Path $local 'companion.log'

function Log($m) {
  try { Add-Content -Path $log -Value ("[" + (Get-Date -Format o) + "] " + $m) -Encoding UTF8 } catch {}
}

# fresh logon: clear the previous clean-exit flag so the pet may start again
if (Test-Path $flag) { Remove-Item $flag -Force }

Log "companion start v2 (start with WorkBuddy, exit with WorkBuddy)"

$closeMark = $null

while ($true) {
  $wb = Get-Process -Name 'WorkBuddy-app' -ErrorAction SilentlyContinue
  if ($wb) {
    $closeMark = $null
    $pet = Get-CimInstance Win32_Process -Filter "name='electron.exe'" |
      Where-Object { $_.CommandLine -like '*wb-pet*' }
    if (-not $pet -and -not (Test-Path $flag)) {
      # 用户手动退出过桌宠（本轮 WorkBuddy 会话内）则不自动拉起
      $uq = $false
      try {
        if (Test-Path $cfgPath) {
          $j = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
          if ($j.userQuit) { $uq = $true }
        }
      } catch {}
      if ($uq) {
        Log "skip start: user quit earlier this WorkBuddy session"
      } else {
        Log "WorkBuddy detected, pet not running -> start via updater"
        Start-Process -FilePath 'powershell' -WindowStyle Hidden -ArgumentList @(
          '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
          '-File', ('"' + $updater + '"')
        )
      }
    }
  } else {
    # WorkBuddy 未运行：新会话允许自动拉起，清除"手动退出"标记
    try {
      if (Test-Path $cfgPath) {
        $j = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($j.userQuit) {
          $j | Add-Member -NotePropertyName userQuit -NotePropertyValue $false -Force
          # 不带 BOM 写回，避免 Electron JSON.parse 失败
          [System.IO.File]::WriteAllText($cfgPath, ($j | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))
          Log "cleared userQuit (WorkBuddy closed)"
        }
      }
    } catch {}
    # WorkBuddy not running: close the pet (same lifecycle)
    $appDir = Join-Path (Split-Path $local -Parent) 'app'
    $main = Get-CimInstance Win32_Process -Filter "name='electron.exe'" |
      Where-Object {
        $_.CommandLine -like ('*' + $appDir + '*') -and
        $_.CommandLine -notlike '*--type=*' -and
        $_.CommandLine -notlike '*watchdog*'
      } | Select-Object -First 1
    if ($main) {
      # graceful close; retry at most every 20s if a previous attempt didn't take
      if (-not $closeMark -or ((Get-Date) - $closeMark).TotalSeconds -gt 20) {
        Log "WorkBuddy not running -> close pet (pid $($main.ProcessId))"
        $p = Get-Process -Id $main.ProcessId -ErrorAction SilentlyContinue
        if ($p) { $null = $p.CloseMainWindow() }
        $closeMark = Get-Date
      }
    } else {
      $closeMark = $null
    }
  }
  Start-Sleep -Seconds 5
}
