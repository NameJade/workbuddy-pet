@echo off
rem WorkBuddy Pet launcher - starts the local-stats desktop pet
setlocal
set "HERE=%~dp0"
if not exist "%HERE%runtime\electron.exe" (
  echo [wb-pet] runtime missing: %HERE%runtime\electron.exe
  pause
  exit /b 1
)
if not exist "%HERE%app\main.js" (
  echo [wb-pet] app missing: %HERE%app\main.js
  pause
  exit /b 1
)
start "" "%HERE%runtime\electron.exe" "%HERE%app"
exit /b 0
