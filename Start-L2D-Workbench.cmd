@echo off
setlocal
cd /d "%~dp0"
if not exist "workbench\web\dist\index.html" (
  echo Build the frontend first. See README.md.
  exit /b 1
)
python workbench/server.py --host 127.0.0.1 --port 8790
