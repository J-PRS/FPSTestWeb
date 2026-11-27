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
for /f "tokens=1,2" %%A in ('node -e "const m=[['broadside','ctf'],['buttes','ctf'],['caldera','ctf'],['rimrock','headhunt'],['bastion','ctf']];console.log(m[Math.floor(Date.now()/86400000)%m.length].join(' '))"') do (set "MAP=%%A" & set "MODE=%%B")
bun _tools\e2e\_botpilot_prod.ts 360 %MAP% %MODE% > "%LOG%" 2>&1
node _tools\ambient_digest.mjs "%LOG%" %MAP% >> _scratch\ambient_watch.log 2>&1
