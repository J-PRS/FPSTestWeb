@echo off
REM === Paths ===
set "PROJECT_DIR=C:\TEMP\_WEB\FPSWebTest"
set "SERVER_DIR=%PROJECT_DIR%\server_bun"
set "BUN_BIN=%USERPROFILE%\.bun\bin"

echo Killing old server processes...
REM Kill dev-watch parents FIRST - they respawn a killed child within
REM seconds, so freeing :8000 before they die is a losing race. NOTE:
REM $_ needs NO escaping in cmd batch (the \$ this file once used is a
REM parse error in PowerShell - those kill lines never worked, and the
REM failure was silent behind the nul redirect). procs.mjs is NOT the
REM tool for this: it protects the live dev stack by design and only
REM reaps orphans - a live dev-watch tree is exactly what it won't kill.
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='bun.exe'\" | Where-Object { $_.CommandLine -match 'dev-watch\.ts' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
REM Then any orphaned bun src/server.ts that survived.
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='bun.exe'\" | Where-Object { $_.CommandLine -match 'src[\\/]server\.ts' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
REM Belt-and-braces: free both canonical ports outright in case a
REM foreign (non-repo) process squats on either. :8001 matters as much
REM as :8000 - a zombie holding the sidecar silently disables the seat
REM handoff for the replacement (the degraded-start trap).
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8000.*LISTENING"') do taskkill /F /PID %%a >nul 2>&1
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8001.*LISTENING"') do taskkill /F /PID %%a >nul 2>&1

REM Give the OS a moment to release the port (TIME_WAIT / handle cleanup).
timeout /t 2 /nobreak >nul

echo Starting server...
set "PATH=%BUN_BIN%;%PATH%"
REM Demo capture lands in demos_out\server - the authoritative half of
REM the dual-demo desync oracle (client .demo + this = wire-truth diff).
set "FPS_DEMO=%PROJECT_DIR%\demos_out\server"
set "FPS_ADMIN_TOKEN=devdemo"
REM Native-shell volatile lane: raw UDP for seq'd binary frames - 
REM gameState advertises udp:{token,port} once this is set.
set "FPS_UDP_PORT=9898"
REM Arena roam: headhunt-rimrock replays relocate the spawn ring to a
REM fresh feature-picked center every round (arenaRoam.ts) - map rotation
REM without new content on structure-less specs.
set "FPS_ARENA_ROAM=1"
cd /d "%SERVER_DIR%"
bun run dev