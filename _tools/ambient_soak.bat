@echo off
REM _tools/ambient_soak.bat - one hands-off prod soak per cycle, verdict
REM lines appended to _scratch\ambient_watch.log. Silent, non-interactive,
REM safe for Scheduled Tasks. The log IS the observability: one line per
REM run with glitch counts, leakcheck slope, bloom health - regressions
REM are visible as line-to-line drift, no human babysitting.
REM Map rotates daily so coverage isn't broadside-only (2026-11-27 - a
REM map-dependent geometry slope hid behind the fixed broadside default).
cd /d "%~dp0.."
set "PATH=%USERPROFILE%\.bun\bin;%PATH%"
set E2E_GPU=1
set LOG=_scratch\ambient_soak_last.log
for /f "tokens=1,2" %%A in ('node _tools\ambient_pick.mjs') do (set "MAP=%%A" & set "MODE=%%B")
bun _tools\e2e\_botpilot_prod.ts 360 %MAP% %MODE% > "%LOG%" 2>&1
node _tools\ambient_digest.mjs "%LOG%" %MAP% >> _scratch\ambient_watch.log 2>&1
REM Perf regression vs the GPU-era baseline (rebased 2026-11-27) - the
REM PERF summary line plus any REGRESSION verdicts join the watch log.
bun _tools\e2e\perf.ts --compare _tools\e2e\baseline.json > _scratch\ambient_perf_last.log 2>&1
findstr /C:"REGRESSION" /C:"PERF bots" _scratch\ambient_perf_last.log >> _scratch\ambient_watch.log 2>&1
REM API surface probe - the 2026-11-27 lesson: /leaderboard et al 404'd
REM in prod for an unknown stretch (fleet matchmaker never forwarded
REM them) and nothing noticed because nothing watched. One line per run.
node _tools\ambient_routes.mjs >> _scratch\ambient_watch.log 2>&1
