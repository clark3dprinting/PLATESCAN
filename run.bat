@echo off
setlocal EnableExtensions
cd /d "%~dp0"

echo ========================================
echo  PlateScan - Starting
echo ========================================
echo.

REM Prefer project-local tools on PATH
if exist "%USERPROFILE%\.local\bin\uv.exe" set "PATH=%USERPROFILE%\.local\bin;%PATH%"
if exist "%USERPROFILE%\.cargo\bin\uv.exe" set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"

where node >nul 2>&1
if errorlevel 1 (
  echo ERROR: Node.js not found.
  echo Run install-requirements.bat first.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo node_modules missing — running install-requirements.bat...
  call "%~dp0install-requirements.bat"
  if errorlevel 1 exit /b 1
)

if not exist "server\.venv\Scripts\python.exe" (
  echo Python ALPR venv missing — running install-requirements.bat...
  call "%~dp0install-requirements.bat"
  if errorlevel 1 exit /b 1
)

echo Starting local ALPR on http://127.0.0.1:8787 ...
start "PlateScan ALPR" /D "%~dp0server" cmd /k ""%~dp0server\start.bat""

REM Give ALPR a moment to boot / download models on first run
timeout /t 3 /nobreak >nul

echo Starting web UI on http://localhost:5173 ...
echo Your browser should open automatically.
echo.
echo Keep both windows open while using PlateScan.
echo Close them when you are done.
echo.

REM Vite config already has open: true — still open as backup
start "" "http://localhost:5173/"

call npm run dev
if errorlevel 1 (
  echo.
  echo ERROR: Frontend failed to start.
  pause
  exit /b 1
)

endlocal
