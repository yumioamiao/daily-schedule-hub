@echo off
set ELECTRON_RUN_AS_NODE=
cd /d "%~dp0"
echo Starting Schedule Center...
if exist "node_modules\electron\dist\electron.exe" (
  start "" "node_modules\electron\dist\electron.exe" --no-sandbox --disable-gpu --disable-software-rasterizer --disable-dev-shm-usage .
) else (
  echo Dependencies not found. Installing, please wait...
  call npm install --no-audit --no-fund
  if not exist "node_modules\electron\dist\electron.exe" (
    echo Install failed. Please run npm install manually.
    pause
    exit /b 1
  )
  start "" "node_modules\electron\dist\electron.exe" --no-sandbox --disable-gpu --disable-software-rasterizer --disable-dev-shm-usage .
)
