@echo off
setlocal
cd /d "%~dp0.."
set "DEMO_PYTHON=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if exist "%~dp0.venv-pc\Scripts\python.exe" set "DEMO_PYTHON=%~dp0.venv-pc\Scripts\python.exe"
if not exist "%DEMO_PYTHON%" set "DEMO_PYTHON=python"
if "%~1"=="" (
  "%DEMO_PYTHON%" -X utf8 -m demo --open-browser
) else (
  "%DEMO_PYTHON%" -X utf8 -m demo %*
)
if errorlevel 1 pause
