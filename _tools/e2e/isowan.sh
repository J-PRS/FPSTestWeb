#!/bin/bash
# Isolated degraded-WAN measurement environment: own server (no parallel-
# work restart contamination), own proxy pair. usage:
#   bash _tools/e2e/isowan.sh up    - spawn isolated stack
#   bash _tools/e2e/isowan.sh down  - tear it down
# Ports: game :8200 (WS), WT :9643, wanproxy :8100->8200, udpproxy :10443->9643
# The server PID is file-pinned because `bun src/server.ts` is
# indistinguishable from the dev-watch child by regex - and the dev
# child must NEVER be taskkilled.
cd "$(dirname "$0")/../.." || exit 1
case "$1" in
up)
  bash _tools/e2e/isowan.sh down >/dev/null 2>&1
  node _tools/procs.mjs --kill "wanproxy|udpproxy" >/dev/null 2>&1
  (cd server_bun && FPS_PORT=8200 bun src/server.ts > ../_scratch/isoserver.log 2>&1 & echo $! > ../_scratch/isoserver.pid)
  sleep 4
  (bun _tools/e2e/wanproxy.ts --port 8100 --up 127.0.0.1:8200 --lat ${WAN_LAT:-75} --jitter ${WAN_JIT:-60} > _scratch/wanproxy.log 2>&1 &)
  (bun _tools/e2e/udpproxy.ts --port 10443 --up 127.0.0.1:9643 --lat ${WAN_LAT:-75} --jitter ${WAN_JIT:-60} --loss ${WAN_LOSS:-0.01} --blackoutat ${BLACKOUT_AT:-0} --blackoutlen ${BLACKOUT_LEN:-2.5} > _scratch/udpproxy.log 2>&1 &)
  sleep 2
  node -e "fetch('http://127.0.0.1:8100/wthash').then(r=>r.text()).then(t=>console.log('iso stack up:', t.slice(0,60))).catch(e=>console.log('FAILED:', e.message))"
  ;;
down)
  if [ -f _scratch/isoserver.pid ]; then
    pid=$(cat _scratch/isoserver.pid)
    cmd //c "taskkill /F /PID $pid" >/dev/null 2>&1
    rm -f _scratch/isoserver.pid
  fi
  node _tools/procs.mjs --kill "wanproxy|udpproxy" >/dev/null 2>&1
  echo "iso down"
  ;;
*) echo "usage: isowan.sh up|down"; exit 1;;
esac
