#!/usr/bin/env bash
# One-shot prod diagnostics: the server half of an Alt+Q paste.
# Usage: bash _tools/diag.sh [lines]   — fetches /admin/diag from every
# fleet worker (they're per-process!), prints metrics + health counters
# + warn tail. Token comes from the box's own env file over SSH.
set -euo pipefail
KEY="${FPS_SSH_KEY:-$HOME/.ssh/oci_anabatic}"
HOST="${FPS_DEPLOY_HOST:-opc@92.5.61.55}"
ssh -i "$KEY" -o ConnectTimeout=10 "$HOST" '
AKEY=$(grep -h "^FPS_ADMIN_TOKEN" ~/kribes/.env ~/kribes/server.env 2>/dev/null | cut -d= -f2 | tr -d "\r" | head -1)
for p in 8001 8002 8003; do
  out=$(curl -s -m 5 -H "Authorization: Bearer $AKEY" "http://127.0.0.1:$p/admin/diag" 2>/dev/null)
  [ -z "$out" ] && continue
  echo "=== worker :$p ==="
  echo "$out" | python3 -c "
import json, sys
try: d = json.load(sys.stdin)
except Exception: print(\"(no json - worker down or old build)\"); sys.exit()
m = d.get(\"metrics\", {})
print(\"metrics:\", {k: m.get(k) for k in (\"players\",\"humans\",\"tick\",\"rooms\") if k in m})
for room, h in (d.get(\"health\") or {}).items():
    interesting = {k: v for k, v in h.items() if v and (k.startswith(\"shot\") or k.startswith(\"drop\") or \"refuse\" in k.lower() or \"aoe\" in k.lower())}
    if interesting: print(f\"health[{room}]:\", interesting)
tail = [l for l in (d.get(\"logTail\") or []) if \"refuse\" in l or \"reject\" in l or \"phantom\" in l or \"WARN\" in l]
print(f\"warn-evidence lines: {len(tail)} (last {min(12, len(tail))} shown)\")
for l in tail[-12:]: print(\" \", l[:220])
"
done
echo "=== journal evidence (refuses/rejects, last 2h) ==="
sudo journalctl -u kribes-fleet --since "-2h" --no-pager 2>/dev/null | grep -E "refuse|reject" | tail -15 | cut -c1-240
'
