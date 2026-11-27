@echo off
REM _tools/ambient_soak.bat - one hands-off prod soak per cycle, verdict
REM lines appended to _scratch\ambient_watch.log. Silent, non-interactive,
REM safe for Scheduled Tasks. The log IS the observability: one line per
REM run with glitch counts, leakcheck slope, bloom health - regressions
REM are visible as line-to-line drift, no human babysitting.
cd /d "%~dp0.."
set "PATH=%USERPROFILE%\.bun\bin;%PATH%"
set E2E_GPU=1
set LOG=_scratch\ambient_soak_last.log
bun _tools\e2e\_botpilot_prod.ts 360 broadside ctf > "%LOG%" 2>&1
node _tools\ambient_digest.mjs "%LOG%" >> _scratch\ambient_watch.log 2>&1
