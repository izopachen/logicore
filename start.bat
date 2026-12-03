@echo off
cd /d "%~dp0"
where npm >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo First run: downloading Electron, this takes about a minute
  call npm install
  if not exist "node_modules\electron\dist\electron.exe" call node node_modules\electron\install.js
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Electron did not download. Check your connection and run this again.
  pause
  exit /b 1
)
rem a copy of this app left running in the background (from this folder or another) would stop this one from opening
powershell -NoProfile -Command "Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -and (Test-Path (Join-Path (Split-Path (Split-Path (Split-Path (Split-Path $_.Path)))) 'src\ring.html')) } | Stop-Process -Force -ErrorAction SilentlyContinue"
start "" "node_modules\electron\dist\electron.exe" . %*
