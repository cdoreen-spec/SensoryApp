@echo off
setlocal
cd /d "%~dp0"

if exist "%~dp0Soulful Sensory OT.exe" (
  start "" "%~dp0Soulful Sensory OT.exe"
  exit /b 0
)

if exist "%~dp0dist\win-unpacked\Soulful Sensory OT.exe" (
  start "" "%~dp0dist\win-unpacked\Soulful Sensory OT.exe"
  exit /b 0
)

where node >nul 2>nul
if %errorlevel%==0 (
  echo Starting Soulful Sensory OT...
  node "%~dp0start.js"
  exit /b %errorlevel%
)

echo Soulful Sensory OT needs the desktop app folder, including "Soulful Sensory OT.exe".
echo Ask Cayley for the Windows zip, unzip it, then double-click "Soulful Sensory OT.exe".
pause
