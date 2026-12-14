@echo off
REM === Paths ===
set "PROJECT_DIR=C:\TEMP\_WEB\FPSWebTest"
set "SERVER_DIR=%PROJECT_DIR%\server_bun"
set "BUN_BIN=%USERPROFILE%\.bun\bin"

echo Killing old server processes...
REM Canonical reaper: whole trees, self-excluding, maintained in one
REM place. The hand-rolled powershell this replaces never worked - the
REM \$ escaping is a parse error in PowerShell (backslash is not an
REM escape char there), so dev-watch parents silently survived every
REM run and respawned a fresh child on :8000 before the new server bound.
node "%PROJECT_DIR%\_tools\procs.mjs" --kill "dev-watch|src[\\/]server\.ts" >nul 2>&1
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
cd /d "%SERVER_DIR%"
bun run dev