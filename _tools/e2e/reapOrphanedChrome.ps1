# Reap ONLY orphaned puppeteer-chrome instances: a leftover from a crashed
# probe has no live bun/node host in its ancestry, while a live sibling
# (multi-client probes, another agent's concurrent run on this shared box)
# always does. The old indiscriminate reaper murdered live siblings - the
# 2026-12-19 "frame detached" fleet mystery: every two-client probe died
# when its second launch reaped the first client's browser, and foreign
# probe launches killed unrelated single-client runs mid-proof.
$procs = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -match 'puppeteer_dev_chrome_profile' }
foreach ($p in $procs) {
  $cur = $p
  $hosted = $false
  for ($i = 0; $i -lt 8; $i++) {
    $par = Get-CimInstance Win32_Process -Filter "ProcessId=$($cur.ParentProcessId)" -ErrorAction SilentlyContinue
    if (-not $par) { break }
    if ($par.Name -match '^(bun|node)(\.exe)?$') { $hosted = $true; break }
    if ($par.Name -eq $cur.Name -and $par.ProcessId -eq $cur.ProcessId) { break }
    $cur = $par
  }
  if (-not $hosted) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Output "reaped orphan chrome pid=$($p.ProcessId)"
  }
}
