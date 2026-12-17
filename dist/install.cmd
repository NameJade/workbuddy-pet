@echo off
rem wb-pet one-time installer. Double-click to install the desk pet.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
echo.
echo Done. Press any key to close.
pause >nul
