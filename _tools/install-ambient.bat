@echo off
REM _tools/install-ambient.bat - register the 4-hourly ambient soak
REM watcher as a Scheduled Task. Run once per clone.
setlocal
set "REPO=%~dp0.."
for %%I in ("%REPO%") do set "REPO=%%~fI"
schtasks /Create /TN "FPSWebTest-ambient-soak" /SC HOURLY /MO 4 ^
  /TR "cmd /c \"\"%REPO%\_tools\ambient_soak.bat\"\"" /F
if %ERRORLEVEL%==0 (
  echo installed: FPSWebTest-ambient-soak every 4h
  echo digest: _scratch\ambient_watch.log - REGRESSION lines are the alarm
  echo remove with: schtasks /Delete /TN FPSWebTest-ambient-soak /F
)
