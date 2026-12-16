#!/usr/bin/env bash
# Server deploy to the A1 - the /health 'build' stamp only tells the
# truth if the tree that produced it was committed, so dirty server_bun/
# or shared/ aborts the push. Usage: bash _tools/deploy_server.sh
# Box identity lives in env (DEPLOYMENT/server.md): FPS_DEPLOY_HOST,
# FPS_SSH_KEY, FPS_REMOTE_DIR (kribes home), FPS_BUN (bun binary).
set -euo pipefail
cd "$(dirname "$0")/.."
KEY="${FPS_SSH_KEY:-$HOME/.ssh/oci_anabatic}"
HOST="${FPS_DEPLOY_HOST:?set FPS_DEPLOY_HOST - see DEPLOYMENT/server.md}"
RDIR="${FPS_REMOTE_DIR:-kribes}"
BUN="${FPS_BUN:-.bun/bin/bun}"

dirty=$(git status --porcelain -- server_bun shared client/src/demo maps/rimrock.json maps/rimrock.bin maps/duel.json maps/headhunt.json maps/botlab.json maps/igunffa.json maps/igunffa_rimrock.json maps/escalade_test.json maps/escalade.bin maps/ballroom.json maps/deathball.bin)
if [ -n "$dirty" ]; then
  echo "deploy: uncommitted changes under server/shared - commit first:"
  echo "$dirty" | head -20
  exit 1
fi
BUILD=$(git rev-parse --short HEAD)
echo "deploy: stamping build $BUILD"

tar -czf /tmp/kribes_sync.tgz \
  server_bun/src server_bun/tests server_bun/package.json server_bun/bun.lock \
  shared client/src/demo maps/rimrock.json maps/rimrock.bin \
  maps/duel.json maps/headhunt.json maps/botlab.json maps/igunffa.json \
  maps/igunffa_rimrock.json maps/escalade_test.json maps/escalade.bin \
  maps/ballroom.json maps/deathball.bin
echo "$BUILD" > /tmp/kribes_build.txt

# Nick-aware drain: operator nicks in FPS_DEPLOY_SKIP_NICKS (comma-separated)
# don't gate the restart - you testing your own build is not a match worth
# protecting. Sanitized to nick-ish characters before interpolation.
SKIPN=$(printf '%s' "${FPS_DEPLOY_SKIP_NICKS:-}" | tr -cd 'A-Za-z0-9_,.-')
# Force is operator intent from THIS shell; inside the ssh heredoc an
# escaped read would look for a nonexistent remote env var instead.
FORCE=$(printf '%s' "${FPS_DEPLOY_FORCE:-0}" | tr -cd '01' | cut -c1)
scp -i "$KEY" /tmp/kribes_sync.tgz /tmp/kribes_build.txt _tools/deploy_drain.py "$HOST:/tmp/"
ssh -i "$KEY" "$HOST" "
  cd ~/$RDIR && tar -xzf /tmp/kribes_sync.tgz &&
  cp /tmp/kribes_build.txt server_bun/build.txt &&
  # Dependencies are part of the server artifact too. In particular the
  # WT JS/native pair must move together; installing before arming drain
  # means a dependency failure leaves the old live server untouched.
  (cd ~/$RDIR/server_bun && ~/$BUN install --frozen-lockfile >/tmp/kribes-bun-install.log 2>&1) || { echo 'deploy: bun install failed'; tail -30 /tmp/kribes-bun-install.log; exit 1; } &&
  if systemctl cat kribes-fleet >/dev/null 2>&1; then
    # Drain-deploy: arm the flag on every worker -> joins refused,
    # humans finish or leave, then restart. Empty workers self-exit on
    # the drain checker anyway; the cap keeps a parked human from
    # blocking forever (fallback = the hard restart it replaced).
    AKEY=\$(grep -h '^FPS_ADMIN_TOKEN' ~/$RDIR/.env ~/$RDIR/server.env 2>/dev/null | cut -d= -f2 | tr -d '\r' | head -1)
    for p in 8001 8002 8003; do curl -s -m 3 -X POST -H \"Authorization: Bearer \$AKEY\" \"http://127.0.0.1:\$p/admin/drain\" >/dev/null || true; done
    for i in \$(seq 1 24); do
      humans=\$(for p in 8001 8002 8003; do curl -s -m 3 \"http://127.0.0.1:\$p/metrics?key=\$AKEY\"; echo; done | SKIPN='$SKIPN' python3 /tmp/deploy_drain.py 2>/dev/null || echo '?')
      echo \"deploy: drain wait \${i}x5s humans=\$humans\"
      [ \"\$humans\" = \"0\" ] && break
      # Explicit operator force: the approval already accepted the match
      # interruption, so spending two minutes in a doomed drain is pure delay.
      [ \"${FORCE}\" = \"1\" ] && { echo \"deploy: force flag - skipping remaining drain\"; break; }
      sleep 5
    done
    # systemctl cannot reap a manually-started/orphaned fleet outside its
    # cgroup (2026-12-15 split-brain prod). After the drain window, kill
    # every exact fleet/worker command before the supervised restart; the
    # anchored pattern cannot match this remote shell itself.
    pids=\$(pgrep -f '^[^ ]*bin/bun src/(fleet|server)[.]ts$' 2>/dev/null || true)
    if [ -n \"\$pids\" ]; then echo \"deploy: reaping fleet/worker pids \$pids\"; kill \$pids 2>/dev/null || true; sleep 1; fi
    sudo systemctl restart kribes-fleet; sleep 8; systemctl is-active kribes-fleet;
  else
    pgrep -f '^[^ ]*bin/bun src/server.ts' | xargs -r kill; sleep 2;
    cd ~/$RDIR/server_bun &&
    set -a; [ -f ~/$RDIR/.env ] && . ~/$RDIR/.env; set +a;
    nohup ~/$BUN src/server.ts > ~/$RDIR/server.log 2>&1 &
    sleep 4;
    pgrep -fa '^[^ ]*bin/bun src/server.ts' | head -2;
  fi;
  grep -ci 'failed to start' ~/$RDIR/server.log || true" </dev/null
echo "deploy: verifying..."
curl -s --max-time 8 "https://${FPS_DEPLOY_URL:-play.jprice.app}/health"
echo

# Public /health is an aggregate and can look correct while one orphaned
# worker keeps serving the old build (2026-12-15: b88 worker held the live
# room behind a new aggregate stamp). Verify every fleet worker directly.
bad=0
for port in 8001 8002 8003; do
  health=$(ssh -i "$KEY" "$HOST" "curl -s -m 3 http://127.0.0.1:$port/health" </dev/null 2>/dev/null || true)
  echo "deploy: worker :$port $health"
  case "$health" in
    *"\"build\":\"$BUILD\""*) ;;
    *) bad=1 ;;
  esac
done
active=$(ssh -i "$KEY" "$HOST" "systemctl is-active kribes-fleet 2>/dev/null" </dev/null 2>/dev/null || true)
echo "deploy: fleet service $active"
if [ "$bad" != 0 ] || [ "$active" != "active" ]; then
  echo "deploy: FAILED - fleet is not uniformly on $BUILD; inspect orphan fleet/worker processes before trusting prod"
  exit 1
fi
