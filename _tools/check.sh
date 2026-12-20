#!/usr/bin/env bash
# Definition of done - run after any change, before handing back.
# Changed-file scoped: lint+fix what you touched, typecheck always,
# test the clusters you reached. Exit 0 = done.
set -euo pipefail
cd "$(dirname "$0")/.."
# bun isn't on PATH in fresh agent shells (Windows Git Bash).
command -v bun >/dev/null || export PATH="$HOME/.bun/bin:$PATH"
# node can likewise be missing in hook/scheduled-task environments.
command -v node >/dev/null || export PATH="/c/Program Files/nodejs:$PATH"
# powershell/netstat (procs.mjs) live in System32 - also missing in stripped envs.
# APPEND, not prepend: System32 first would shadow MSYS coreutils
# (Windows sort.exe has no -u) and break the pipeline.
command -v netstat >/dev/null || export PATH="$PATH:/c/Windows/System32:/c/Windows/System32/WindowsPowerShell/v1.0"

# Only one check runs at a time - a previous instance is killed, tree
# and all (its bun-test/vite/mapshot children die with it). The live
# run is protected by procs.mjs's caller-chain walk.
node _tools/procs.mjs --kill 'check\.sh'

# --fast: everything below except the netbot shard - real-socket tests are
# wall-clock bound and are ~85% of runtime. For bot/shared work the
# scenario+unit shard carries the signal anyway.
# --fastest: compile + lint only - no tests, no screenshot. Use for a
# quick "did I break the build" probe; NOT the definition of done.
FAST=0
FASTEST=0
JSON=0
for _a in "${@:-}"; do
  [ "$_a" = "--fast" ] && FAST=1
  [ "$_a" = "--fastest" ] && FASTEST=1
  [ "$_a" = "--json" ] && JSON=1
done

# --json: machine-readable verdict for agent self-repair. Every stage
# tags GATE; the EXIT trap writes _tools/health/verdict.json (gitignored)
# with {gate, exitCode, mode, ts} no matter how the run ends.
GATE=scan
if [ "$JSON" -eq 1 ]; then
  MODE=full; [ "$FAST" -eq 1 ] && MODE=fast; [ "$FASTEST" -eq 1 ] && MODE=fastest
  trap "rc=\$?; mkdir -p _tools/health; printf '{\"gate\":\"%s\",\"exitCode\":%d,\"mode\":\"$MODE\",\"ts\":\"%s\"}\n' \"\$GATE\" \"\$rc\" \"\$(date -u +%FT%TZ)\" > _tools/health/verdict.json" EXIT
fi

# Default scope is the mutable worktree. Hooks validating a committed
# artifact pass CHECK_DIFF_BASE/CHECK_DIFF_HEAD so foreign dirty files in the
# shared checkout cannot launder into (or falsely block) that artifact.
RATCHET_MODE=(--worktree)
if [ -n "${CHECK_DIFF_BASE:-}" ] && [ -n "${CHECK_DIFF_HEAD:-}" ]; then
  CHANGED=$(git diff --name-only "$CHECK_DIFF_BASE" "$CHECK_DIFF_HEAD" -- '*.ts' '*.tsx' | sort -u)
  RATCHET_MODE=(--range "$CHECK_DIFF_BASE" "$CHECK_DIFF_HEAD")
else
  CHANGED=$(git diff --name-only HEAD -- '*.ts' '*.tsx' | sort -u)
fi
if [ -z "$CHANGED" ]; then
  echo "check: no changed ts/tsx files - nothing to verify"
  exit 0
fi
echo "check: $(echo "$CHANGED" | wc -l) changed files"

# Sanity abort: a real change touches tens of files, never hundreds.
# A 936-file list once let oxlint --fix rewrite ~190 unrelated files - 
# refuse wholesale churn so a foreign diff can't launder through the gate.
GATE=sanity
N=$(echo "$CHANGED" | wc -l)
if [ "$N" -gt 100 ]; then
  echo "check: ABORT - $N changed ts/tsx files exceeds the 100-file sanity cap."
  echo "check: a foreign process likely dirtied the tree; inspect git status first."
  exit 1
fi

# Root cleanliness is a worktree-hygiene gate, not a property of the pushed
# commit: intentional local runtime roots (.openchamber/assets/server run
# dirs) never exist in a clean artifact worktree. Artifact validation skips it.
GATE=rootcheck
if [ -n "${CHECK_DIFF_BASE:-}" ] && [ -n "${CHECK_DIFF_HEAD:-}" ]; then
  echo "check: artifact range mode - skipping worktree root inventory"
else
  node utils/_rootcheck.mjs
  node utils/_rootcheck.mjs --scope client
  node utils/_rootcheck.mjs --scope server_bun
fi
# shared/ is exempt - it's a flat sim library by design, not a clutter target.

# Moat ratchet - no client->server_bun imports outside the gated P2P
# host + tests. Cheap; every check mode.
GATE=moat
node utils/_moatcheck.mjs || exit 1

# _docs filename convention (YYYY-MM-DD_UPPER_SNAKE.md; KEEP list in the
# tool covers living trackers). Cheap; fails on off-spec names.
GATE=docnames
node _tools/docnames.mjs --check || {
  echo "check: _docs filenames off-spec - run 'node _tools/docnames.mjs --fix' or name it correctly."
  exit 1
}

# Changelog convention: code changes should ship a changelog.txt entry
# (prepend 'YYYY-MM-DD - <summary>'). Warn only - not a hard gate, since
# the agent batches many iterations before the final commit.
# Fastest is the pre-push/quick probe shape: at that point a finished
# commit has already absorbed its own changelog entry, so a worktree diff
# can only see foreign in-flight files and the warning misattributes them.
if [ "$FASTEST" -eq 0 ] && ! git diff --name-only HEAD | grep -qx 'changelog.txt'; then
  if git diff --name-only HEAD -- 'shared/' 'server_bun/src/' 'client/src/' 'maps/' | grep -q .; then
    echo "check: WARNING - code changed but changelog.txt not updated (append 'YYYY-MM-DD - <summary>' via _tools/logline.mjs)"
  fi
fi

# Lint first - the fixer may rewrite files, so it runs before tests.
# (The fixer leaves edits UNSTAGED; staging is the caller's business.)
GATE=lint
# oxlint exits 1 with "No files found" when every input is inside an
# ignorePatterns path (_tools, _reports) - and xargs turns that into a
# fatal 123 under set -e. Foreign in-flight probe scripts are exactly the
# common case, so filter the lint-exempt roots out before invoking.
LINTABLE=$(echo "$CHANGED" | grep -v -e '^_tools/' -e '^_reports/' || true)
if [ -n "$LINTABLE" ]; then
  echo "$LINTABLE" | xargs -r -n 50 npx -y oxlint --fix
else
  echo "check: no lintable changed files (all under lint-exempt roots) - skipping oxlint"
fi

# Debt ratchet: fail when the diff touches code carrying lint warnings
# (function-scoped rules blame the whole function). Same gate pre-commit runs.
GATE=lintratchet
node _tools/lintratchet.mjs "${RATCHET_MODE[@]}" || exit 1

# tsgo (native tsc) is ~3x faster for the same tsconfig; tsc is the fallback.
GATE=typecheck
(cd client && npx -y -p @typescript/native-preview tsgo --noEmit) \
  || (cd client && ./node_modules/.bin/tsc --noEmit)

# bun test transpiles, it doesn't typecheck - a wrong import path or a
# stub missing interface members runs green while breaking tsc. Server
# tests have hit this hole twice; typecheck when server/shared changed.
if echo "$CHANGED" | grep -qE '^(shared|server_bun)/'; then
  GATE=typecheck-server
  (cd server_bun && bunx tsc --noEmit)
fi

CLIENT_FILES=$(echo "$CHANGED" | grep '^client/' | sed 's|^client/||' || true)
if [ "$FASTEST" -eq 1 ]; then
  echo "check: --fastest - skipping client vitest (compile+lint only)"
elif [ -n "$CLIENT_FILES" ]; then
  # related runs only tests covering the touched files; fall back to
  # the full suite when nothing relates (new files, dead ends).
  GATE=vitest
  (cd client && echo "$CLIENT_FILES" | xargs ./node_modules/.bin/vitest related --run) \
    || (cd client && ./node_modules/.bin/vitest run)
fi

if [ "$FASTEST" -eq 1 ]; then
  echo "check: --fastest - skipping all server tests (compile+lint only)"
elif echo "$CHANGED" | grep -qE '^(shared|server_bun)/'; then
  GATE=server-tests
  # Two parallel shards - the netbot tests are ~85% of wall time (real
  # sockets, wall-clock bound); everything else is seconds. ~207s → ~125s.
  if [ "$FAST" -eq 1 ]; then
    echo "check: --fast - skipping tests/netbot (wall-clock socket suite)"
    # trailing slashes matter: 'tests/net' substring-matches 'tests/netbot'.
    (cd server_bun && bun test tests/scenarios tests/net/ tests/*.test.ts)
  else
    (cd server_bun && bun test tests/netbot) & slow=$!
    (cd server_bun && bun test tests/scenarios tests/net/ tests/*.test.ts) & fast=$!
    rc=0
    wait $slow || rc=1
    wait $fast || rc=1
    [ $rc -eq 0 ]
  fi
fi

# Visual checkpoint: scene-visible code can't be verified by typecheck - 
# boots the stack, frames a shot, and you MUST read the PNG it prints.
if [ "$FASTEST" -eq 1 ]; then
  echo "check: --fastest - skipping visual screenshot (run full check.sh to capture)"
elif echo "$CHANGED" | grep -qE '^client/src/(world|effects|structures|projectiles|shaders|entities)/'; then
  # E2E_GPU=1 always: SwiftShader shots capture ~4KB black JOINING
  # screens and the checkpoint would verify nothing (2026-11-07 autopsy).
  # The size guard fails loudly when a shot lands under ~8KB - real
  # frames are 24KB+; a black overlay compresses to ~4KB.
  GATE=visual
  E2E_GPU=1 bun _tools/e2e/mapshot.ts && shot=$(ls -t _tools/e2e/shots/*.png | head -1) && \
    [ "$(wc -c < "$shot")" -ge 8000 ] || { echo "check: mapshot looks blind - $shot is under 8KB"; exit 1; }
  echo "check: READ THE SHOT - $shot - render code changed; green tests do not see the screen"
fi

# Circular-dependency ratchet: madge counts cycles in client+server; fail
# if either exceeds _tools/cycle-baseline.json (prevents NEW cycles).
if [ "$FASTEST" -eq 0 ]; then
  GATE=cycles
  node _tools/check-cycles.mjs || { echo "check: circular-dependency ratchet failed"; exit 1; }
fi

GATE=done
if [ "$FASTEST" -eq 1 ]; then
  echo "check: --fastest DONE (compile+lint only - NOT the definition of done; run full check.sh before handing back)"
else
  echo "check: DONE"
fi
