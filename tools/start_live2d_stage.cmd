@echo off
REM Live2D stage (repo public/ + stage\stage_server.py) - idempotent start on 8111
REM 2026-12-04: paths are repo-relative; set L2D_PY to override the interpreter.
setlocal
set "ROOT=%~dp0.."
if defined L2D_PY (set "PY=%L2D_PY%") else (set "PY=C:\Users\17880\cyber-xiaoya-live\.venv\Scripts\python.exe")
set "PORT=8111"
if not "%~1"=="" set "PORT=%~1"

set CODE=
for /f "delims=" %%c in ('curl -s -o NUL -w "%%{http_code}" --max-time 2 http://127.0.0.1:%PORT%/api/health 2^>NUL') do set CODE=%%c
if "%CODE%"=="200" (
  echo [Live2D] already running on %PORT%
  exit /b 0
)

cd /d "%ROOT%"
if not exist "%ROOT%\logs" mkdir "%ROOT%\logs"
start "" /min cmd /c ""%PY%" "stage\stage_server.py" > logs\stage.out.log 2>&1"
echo [Live2D] starting on http://127.0.0.1:%PORT%   (root=%ROOT%)
endlocal
