@echo off
setlocal
cd /d "%~dp0"
echo SKYGRID Network Integrity Monitor
echo.
echo 1. Open an offline demo in my browser
echo 2. Start read-only Windows monitoring on this PC
echo 3. Exit
echo.
echo Reports stay on this device. Press Ctrl+C in this window to stop monitoring.
choice /C 123 /N /M "Choose 1, 2 or 3 "
if errorlevel 3 exit /b
if errorlevel 2 goto monitor
start "" "%~dp0dashboard.html"
exit /b
:monitor
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Windows monitoring requires Node.js 24.x. The offline demo works without it.
  pause
  exit /b 1
)
node.exe "%~dp0cli.mjs" --windows --open
if errorlevel 1 pause
