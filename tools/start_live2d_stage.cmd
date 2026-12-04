@echo off
REM Live2D stage (zhiming public/ + our shim) - idempotent start on port 8111
REM 2026-12-04 fix: 原来的健康检查用 powershell 的 exit 0，在部分环境里 errorlevel 不可靠，
REM 导致「已经在跑」也会再拉一个实例（第二个绑定失败就退出，看起来像没启动）。改用 curl 取状态码。
setlocal
set PY=C:\Users\17880\cyber-xiaoya-live\.venv\Scripts\python.exe
set DIR=C:\Users\17880\live2d-src

set CODE=
for /f "delims=" %%c in ('curl -s -o NUL -w "%%{http_code}" --max-time 2 http://127.0.0.1:8111/api/health 2^>NUL') do set CODE=%%c
if "%CODE%"=="200" (
  echo [Live2D] already running on 8111
  exit /b 0
)

cd /d "%DIR%"
if not exist "%DIR%\logs" mkdir "%DIR%\logs"
start "" /min cmd /c ""%PY%" stage_server.py > logs\stage.out.log 2>&1"
echo [Live2D] starting on http://127.0.0.1:8111
endlocal
