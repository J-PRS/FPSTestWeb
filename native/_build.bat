@echo off
setlocal
pushd "%~dp0"

rem hutch is installed per-user, not on PATH; `hutch run build` produces the
rem stable INSTALLER tree (self-extracting stub - dist must never ship that),
rem while `hutch electrobun build` produces the portable dev layout dist needs.
set "HUTCH=%USERPROFILE%\.hutchin\hutch.exe"
if not exist "%HUTCH%" (
  echo Hutch CLI not found at %HUTCH%.
  popd
  exit /b 1
)

call "%HUTCH%" electrobun build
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
