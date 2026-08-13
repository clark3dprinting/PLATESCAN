@echo off
setlocal EnableExtensions
cd /d "%~dp0"

echo ========================================
echo  PlateScan - Install Requirements
echo ========================================
echo.

REM ---- Node.js ----
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js not found. Trying winget install...
  where winget >nul 2>&1
  if errorlevel 1 (
    echo.
    echo ERROR: Node.js is missing and winget is not available.
    echo Install Node.js 18+ from https://nodejs.org then run this again.
    pause
    exit /b 1
  )
  winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  if errorlevel 1 (
    echo ERROR: Could not install Node.js.
    pause
    exit /b 1
  )
  echo Refreshing PATH for this session...
  call :refresh_path
)

for /f "tokens=*" %%v in ('node -v 2^>nul') do set NODE_VER=%%v
echo Node: %NODE_VER%
where npm >nul 2>&1
if errorlevel 1 (
  echo ERROR: npm not found. Reinstall Node.js and try again.
  pause
  exit /b 1
)

echo.
echo Installing frontend packages (npm^)...
call npm install
if errorlevel 1 (
  echo ERROR: npm install failed.
  pause
  exit /b 1
)

REM ---- uv (Python package manager) ----
where uv >nul 2>&1
if errorlevel 1 (
  if exist "%USERPROFILE%\.local\bin\uv.exe" (
    set "PATH=%USERPROFILE%\.local\bin;%PATH%"
  )
)
where uv >nul 2>&1
if errorlevel 1 (
  echo.
  echo Installing uv...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
  if exist "%USERPROFILE%\.local\bin\uv.exe" (
    set "PATH=%USERPROFILE%\.local\bin;%PATH%"
  )
  if exist "%USERPROFILE%\.cargo\bin\uv.exe" (
    set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
  )
)

where uv >nul 2>&1
if errorlevel 1 (
  echo ERROR: uv is not available after install.
  echo Install from https://github.com/astral-sh/uv then re-run this script.
  pause
  exit /b 1
)

echo.
echo Setting up Python 3.12 ALPR environment...
cd /d "%~dp0server"

if not exist ".venv\Scripts\python.exe" (
  uv venv --python 3.12 .venv
  if errorlevel 1 (
    echo ERROR: Could not create Python venv. Is Python 3.12 available via uv?
    pause
    exit /b 1
  )
)

echo Installing ALPR packages from requirements.txt...
uv pip install --python ".venv\Scripts\python.exe" -r requirements.txt
if errorlevel 1 (
  echo ERROR: Python package install failed.
  pause
  exit /b 1
)

cd /d "%~dp0"
echo.
echo ========================================
echo  Install complete.
echo  Double-click run.bat to start PlateScan.
echo ========================================
pause
exit /b 0

:refresh_path
set "PATH=%ProgramFiles%\nodejs;%ProgramFiles(x86)%\nodejs;%LOCALAPPDATA%\Programs\nodejs;%PATH%"
exit /b 0
