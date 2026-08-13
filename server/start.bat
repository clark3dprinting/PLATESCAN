@echo off
setlocal EnableExtensions
cd /d "%~dp0"

if exist "%USERPROFILE%\.local\bin\uv.exe" set "PATH=%USERPROFILE%\.local\bin;%PATH%"
if exist "%USERPROFILE%\.cargo\bin\uv.exe" set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"

if not exist ".venv\Scripts\python.exe" (
  echo ALPR venv missing. Run install-requirements.bat from the project root.
  pause
  exit /b 1
)

echo Local ALPR starting on http://127.0.0.1:8787 ...
echo First run may download AI models — wait until it says ready.
echo.
".venv\Scripts\python.exe" -m uvicorn main:app --host 127.0.0.1 --port 8787
if errorlevel 1 (
  echo.
  echo ALPR server stopped with an error.
  pause
)
endlocal
