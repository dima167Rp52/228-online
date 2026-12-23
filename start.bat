@echo off
setlocal
cd /d "%~dp0"
echo ==============================
echo          228 ONLINE
echo ==============================
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 20 or newer.
  pause
  exit /b 1
)
echo Installing project dependencies...
call npm install
if errorlevel 1 (
  echo Dependency installation failed. Check your internet connection.
  pause
  exit /b 1
)
echo Starting 228 Online...
call npm start
pause
