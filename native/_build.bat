@echo off
setlocal
pushd "%~dp0"

where hutch >nul 2>nul
if errorlevel 1 (
  echo Hutch CLI is not on PATH. Install/enable Hutch, then run this again.
  popd
  exit /b 1
)

call hutch run build
set "RESULT=%ERRORLEVEL%"
if errorlevel 1 (
  popd
  exit /b %RESULT%
)

rem Clean ready-to-run copy: the app is launcher.exe + its sibling DLLs +
rem Resources, nothing else from the build tree is needed at runtime.
set "SRC=%~dp0build\dev-win-x64\hello-world-dev"
set "DST=%~dp0dist"
if exist "%DST%" rmdir /s /q "%DST%"
mkdir "%DST%"
xcopy /E /I /Y /Q "%SRC%\bin" "%DST%\bin" >nul
xcopy /E /I /Y /Q "%SRC%\Resources" "%DST%\Resources" >nul
echo Ready: %DST%\bin\launcher.exe
popd
exit /b 0
