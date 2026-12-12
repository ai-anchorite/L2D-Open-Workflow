@echo off
setlocal DisableDelayedExpansion
pushd "%~dp0" || goto failed
if not exist "workbench\server.py" (
  echo ERROR: Extract the entire ZIP to a writable folder before launching.
  goto failed
)

set "runner="
if exist ".venv\Scripts\python.exe" call :detect .venv\Scripts\python.exe
if not defined runner call :detect python
if not defined runner call :detect py -3
if not defined runner (
  echo ERROR: Install Python 3.11 or newer, enable Add Python to PATH and retry.
  echo https://www.python.org/downloads/windows/
  goto failed
)
if /i "%~1"=="--check" goto check
if exist "workbench\web\dist\index.html" goto launch

echo The web interface has not been built. Checking for Node.js and npm...
call npm.cmd --version >nul 2>&1
if errorlevel 1 goto no_web
if exist "workbench\web\node_modules\.bin\vite.cmd" goto build
echo Installing the web dependencies from the lockfile...
call npm.cmd --prefix workbench\web ci --no-fund --no-audit
if errorlevel 1 goto no_web
:build
call npm.cmd --prefix workbench\web run build
if errorlevel 1 goto no_web

:launch
echo Starting L2D Workbench. Keep this window open. Press Ctrl+C to stop.
%runner% -B workbench\server.py --launch
if errorlevel 1 goto failed
popd
exit /b 0

:check
%runner% -B workbench\server.py --check
if errorlevel 1 goto failed
popd
exit /b 0

:detect
%* -c "import sys; sys.exit(0 if sys.version_info >= (3,11) else 1)" >nul 2>&1
if not errorlevel 1 set "runner=%*"
exit /b 0

:no_web
echo ERROR: Download the prebuilt L2D-Open-Workflow ZIP from Releases.
echo Source checkouts require Node.js 22.12+ and npm for the first build.
:failed
if /i not "%~1"=="--check" pause
exit /b 1
