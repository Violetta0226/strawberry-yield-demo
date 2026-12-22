@echo off
setlocal
cd /d "%~dp0.."
set "PC_PYTHON=%~dp0.venv-pc\Scripts\python.exe"
if not exist "%PC_PYTHON%" set "PC_PYTHON=python"
if "%~1"=="" (
  "%PC_PYTHON%" -X utf8 -m demo --adapter pc --open-browser
) else (
  "%PC_PYTHON%" -X utf8 -m demo --adapter pc %*
)
if errorlevel 1 pause
