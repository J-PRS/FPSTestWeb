@echo off
setlocal
rem Prefer the clean dist copy; fall back to the raw build tree.
set "APP=%~dp0dist\bin\launcher.exe"
if not exist "%APP%" set "APP=%~dp0build\dev-win-x64\hello-world-dev\bin\launcher.exe"

if not exist "%APP%" (
  echo Native build not found. Run _build.bat first.
  exit /b 1
)

rem WebView2 GPU flags (best practice per MicrosoftEdge/WebView2Feedback#5072
rem and chromium flags): force the high-performance GPU path, rasterization
rem and zero-copy - stock WebView2 compositing measured 7x slower than the
rem same page in Brave (38ms vs 5.5ms frames, 2026-11-26 soak).
rem LocalNetworkAccessChecks: Chromium blocks public-origin pages from ws://127.0.0.1
rem outright (verified headless 2026-11-26) - the UDP shim IS loopback by design.
set "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--force_high_performance_gpu --enable-gpu-rasterization --enable-zero-copy --ignore-gpu-blocklist --disable-features=LocalNetworkAccessChecks"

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
