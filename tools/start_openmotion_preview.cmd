@echo off
rem OpenMotion local render service for dsh-fish-soul (video.provider=openmotion)
rem preview.ts spawns server.ts detached then exits by itself; a flashing window is normal.
set "MOTION_DATA_DIR=C:\Users\17880\openmotion-data"
set "PORT=4173"
set "MOTION_HEADLESS=1"
cd /d "C:\Users\17880\openmotion-0.2.1"
node -e "fetch('http://127.0.0.1:4173/api/health',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
if %ERRORLEVEL%==0 (
  echo [OpenMotion] already running on 4173
  exit /b 0
)
node --experimental-strip-types preview.ts >> "C:\Users\17880\openmotion-data\startup.log" 2>&1
