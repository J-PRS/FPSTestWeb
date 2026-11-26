@echo off
setlocal
rem Prefer the clean dist copy; fall back to the raw build tree.
set "APP=%~dp0dist\bin\launcher.exe"
if not exist "%APP%" set "APP=%~dp0build\dev-win-x64\hello-world-dev\bin\launcher.exe"

if not exist "%APP%" (
  echo Native build not found. Run _build.bat first.
  exit /b 1
)

rem Prod: the public client on anabatic.gg - it discovers the fleet
rem endpoints itself (same as browser players), no server pin needed.
set "CLIENT_URL=https://anabatic.gg/"

rem UDP relay targets the live box lane (FPS_UDP_PORT on the OCI host).
set "UDP_TARGET_HOST=92.5.61.55"
set "UDP_TARGET_PORT=9898"

pushd "%~dp0"
start "" /wait "%APP%"
set "RESULT=%ERRORLEVEL%"
popd
exit /b %RESULT%
