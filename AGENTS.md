# ANABATIC - Agent Guide

> The game is **Anabatic** (anabatic.gg). "KRIBES" was the dev codename - 
> dated `_docs/` entries and the `KRIBES_SIGN_KEY` env var still use it;
> don't put the codename in new player-facing copy.

Browser multiplayer FPS: **Tribes gameplay, Krunker performance and
accessibility**. Skiing, jetpacks, spinfusor combat, base assets - in a
browser tab, fast enough for any laptop. Three.js client, Bun server
(WS/WebTransport/RTC), shared deterministic sims.

## Commands

```bash
cd server_bun && bun test                        # server tests - must stay green
cd server_bun && bun test tests/scenarios/       # gameplay scenario tests
cd client && ./node_modules/.bin/tsc --noEmit    # client typecheck
cd client && ./node_modules/.bin/vitest run      # client tests
cd client && npx -y oxlint src                   # lint
bash _tools/check.sh --fastest                    # quick compile+lint probe (~30-60s); NOT the gate
# rootcheck (utils/_rootcheck.mjs) runs inside check.sh and CI for the repo,
# client/, server_bun/, and shared/ roots. Each has its own index_root.txt.
# When a rootcheck fails, investigate the new entry FIRST: scratch/log/
# accident files move to ZZZ_ROOT/, _scratch/, or logs/. The matching
# index_root.txt --update IS the right fix for genuinely new top-level things - but
# scratch-patterned names (.log, stray .txt, shell-quoting accidents) are
# refused even when indexed, so archiving beats indexing there.
# Windows clean stack: .\devup.bat = reap stale dev procs (_tools/reap.mjs)
# + free :5400/:8000 + launch both. run_all.bat = same without the reaper.
node _tools/procs.mjs            # list every repo-rooted process (zombie check)
node _tools/procs.mjs --kill [regex]  # kill them (whole trees) - check.sh
# already kills a previous check.sh run this way at startup; pre-commit
# sweeps silently; _tools/sweep.bat + install-sweep.bat = 2h Scheduled Task.
# Long/background commands always get a timeout - fire-and-forget is how
# the 278h hung processes got here.
node _tools/health.mjs [--if-stale 24] [--fast]
# repo health → _tools/health/latest.md (LL-readable, gitignored; sweep
# refreshes daily). Census: procs/git/branches/markers/disk + cycles vs
# baseline + knip + jscpd. --fast = census only, skips the minute-plus audits.
node _tools/shotwebp.mjs [--days N]     # shrink old shot PNGs → 80% webp in
# place (sweep runs it; skips precision captures, referenced filenames, and
# files <N days old). If a tool diffs a PNG, keep its name matching the
# precision pattern (diff|alpha|heat|mask|height|normal|baseline|spec|depth)
# or it will be compacted once it's a week old.
# === GAME SERVER RESTARTS - READ BEFORE TOUCHING PROCESSES ===
# NEVER taskkill server_bun. dev-watch.ts supervises it: a dead child
# respawns within ~5s anyway, so kills race the supervisor and waste a
# cycle. To reload new code (incl. shared/, which --watch misses):
#   curl http://127.0.0.1:8000/dev/shutdown
# or just wait - file changes auto-restart after a 5s debounce.
# Graceful close frames + seat handoff; players ride through.
# The supervised child has FPS_ADMIN_TOKEN=devdemo - ops routes
# (/metrics /status /wire /admin/*) take ?key=devdemo.
E2E_GPU=1 bun _tools/e2e/all.ts                  # headless E2E - ALWAYS run with real GPU
# browser.ts GL backends: default SwiftShader is SLOW - GLB loads take
# 60-90s+, sim time crawls, and timing assertions flake. Never run
# browser tests on software rendering when the GPU is available:
# set E2E_GPU=1 for every e2e/soak/screenshot run (fast, still no
# window, works on a locked PC). E2E_HEADED=1 = visible Chrome + GPU
# (unlocked PCs only). Only fall back to SwiftShader when no GPU
# exists at all. Also launchClient's waitFor() gates on window.__test - 
# pages that don't set it (posedump.html) must poll window.__ready via
# waitForFunction.
bun _tools/e2e/perf.ts --compare _tools/e2e/baseline.json   # perf regression vs baseline
bash _tools/check.sh                             # DEFINITION OF DONE - run before handing back
bun _tools/profload.ts --bots 64 --secs 40       # server CPU under real-socket load: tracked
                                                # children, port preflight, JSON report, no zombies.
                                                # --cpuprof (graceful flush), --attach, --sweep
                                                # (kill every stale netBot proc). NEVER hand-spawn
                                                # netBot/server backgrounds - they outlive the
                                                # measurement and contaminate the next one.
bash _tools/review.sh                            # dump diff + verifier prompt for a fresh-context review agent
# bun: export PATH="$HOME/.bun/bin:$PATH"   (Windows, Git Bash)
# Windows: plain `bash` is WSL and its git counts every CRLF file as
# changed, so check.sh aborts on its 100-file sanity cap. Use Git Bash:
# & 'C:\Program Files\Git\bin\bash.exe' -lc "bash _tools/check.sh"
```

**Definition of done:** `bash _tools/check.sh` exits 0. It lints+fixes
the changed files, typechecks the client, runs related vitest tests, and
runs `bun test` when `shared/` or `server_bun/` changed, and captures a
headless screenshot when scene code (`world|effects|structures|
projectiles|shaders|entities`) changed - READ that PNG, green tests do
not see the screen. The individual commands above are for debugging;
check.sh is the gate. Before committing a big diff, run `review.sh` and
hand its diff + prompt to a fresh-context verifier agent - the author
never grades itself. A git
`pre-commit` hook lint-fixes staged files - keep it fast, don't add the
suite to it.

Ports: game client (Vite) **:5400**, game server (Bun) **:8000**.
`:5173` is a different project's dev server - not the game.

Port map:
- `:5400` canonical Vite dev (HMR ws shares it); `:5500` `vite preview`
  (prod build).
- `:8000` dev-watch's supervised `bun src/server.ts`; `:8001` = dev-watch's
  own sidecar - `/state` seat handoff + `/restart` countdown the client
  polls every 500ms (backs off after 8 refusals: spawned/prod servers have
  no watcher). WebTransport = `port+1443` (so :8000→9443).
- `upStack()` (e2e) spawns its own stack: game server probes **8477→8536**
  (UDP+TCP must both be free - WT shares the number; its +1 gets the
  /restart poll spam with nobody answering), vite probes **5399→5458**.
  `:5399` is the scan floor, not a service anyone runs.

Ghost-port rules (fixed 2026-10-27, `_tools/e2e/env.ts`): spawned stacks
must `tcpFree`/`udpFree` a port before adopting it - a health check
answers on ANY listener, so an orphaned grandchild (npx/cmd wrappers
survive killed runners on Windows) passes it while your strictPort spawn
dies. `down()` kills by port via netstat, not just child handles - that's
what reaps the grandchildren. If :5399/:8477 "works but serves stale
code," a ghost owns it: `node _tools/procs.mjs --kill`.

## Deployment

- The OCI VPS (`play.jprice.app`) is **game-server only** - Caddy proxies
  API paths (`/ws`, `/health`, ...) to :8000 and 404s everything else. The
  static client bundle is NOT served from the box; `~/anabatic-client` is
  legacy. Today's public client is the local `:5500` preview tunneled out.
- Direction: client moves to an **unmetered CDN** (free-tier OCI egress
  would be the bill; the box stays API/game traffic only). No CDN deploy
  path is scripted yet - when building it, document it in `deployment/`.
- UDP volatile lane: `FPS_UDP_PORT=9898` + NSG ingress - see
  `deployment/server.md`.
- Transports (decided 2026-11-07): WT (QUIC datagrams) → WS fallback for
  dedicated play; the server is public so no ICE needed at all. **No
  TURN, ever** - metered relay bandwidth would bankrupt the project.
  `FPS_ICE_SERVERS` stays unset. P2P duels (`?p2p=`) use free Google
  STUN, best-effort only; symmetric-NAT pairs fail clean. In-game it's
  presented as **LAN duel** (`lobbyPanel.ts`, `P2P_ENABLED` flag) - on a
  LAN it needs nothing; over WAN it's best-effort by design. Details:
  `_docs/2026-10-26_TRANSPORT_TIERS.md`.
- **RTC/P2P lanes are PARKED** (2026-11-22): `/rtc`, `/rtcs`,
  `/rtcconfig`, `/rtc/lobbies` all 404 unless `FPS_RTC=1`. Prod clients
  never race rtc (dev-gated `?p2p`, `?net=rtc` is a test pin), so the
  lane was live surface with zero legit traffic. `RtcServer`/`RtcRelay`/
  `client/src/networking/p2p/` stay in-tree for LAN-duel dev - set
  `FPS_RTC=1` to restore the whole surface unchanged.

## Layout

- `shared/` - sims + protocol (deterministic). `server_bun/src/` - authority.
  `client/src/` - render, prediction, HUD. `maps/` - spec JSONs.
  `_tools/` - soaks + headless capture. `ROADMAP.md` is the living
  manifesto (read first). `changelog.txt` append `YYYY-MM-DD - <summary>`
  via `node _tools/logline.mjs changelog.txt "<entry>"` - oldest->newest,
  append-only (never rewrite the file; same for `.agents/memory/*.md`).
  `_docs/INDEX.md` is the catalog of all 200+ docs - read it before
  hunting in `_docs/`. Full layer map: `ARCHITECTURE.md`.
- Filename prefixes are the clusters (flat dirs by design):
  `bot*` bot brains · `Room*`/`room*` match sim · `combat*`/`envClaims`/
  `hitLedger`/`killFeed` damage funnel · `moveClaims`/`moveJudge`/`rewind`/
  `claimLedger`/`validation` claim adjudication · `Player*`/`player*`
  local player assembly · `*Config.ts` weapon tables · `creature*`
  species sim · `tick*`/`TickLoop`/`simClock` tick pipeline.

## Agent git protocol

- Concurrent agents must not edit one checkout. Before nontrivial work, create
  an isolated task worktree:
  `node _tools/agentwt.mjs create <task-slug> [--base master]`
  It creates a sibling directory under `<repo>_worktrees/`, a branch
  `agent/<task-slug>`, and links the local `node_modules` folders. Those
  dependency links are shared; change dependencies only in the primary
  checkout. A worktree isolates files and the git index, not ports, dev
  servers, databases, or other machine-local runtime state.
- Every agent commit goes through the repo helper, never raw `git commit`:
  `node _tools/git-safe.mjs commit --message-file <file> [--allow-small] -- <explicit files>`
  Write the message with a native file/write tool, then pass its path. Never
  inline multiline commit text in Bash or PowerShell, never nest one shell in
  another, and never use `git commit -m "$(cat <<'EOF' ... )"`. The helper
  builds the commit in a private index, serializes git writes repo-wide,
  verifies exact paths, runs the pre-commit hook, and updates the branch with
  compare-and-swap so another agent cannot be overwritten.
- Use `--allow-small` only for a deliberate focused fix below the 50-line
  commit floor. Use `--no-verify` only when bypassing the hook is itself the
  intended decision.
- Raw non-interactive `git commit` is rejected by the pre-commit hook. If
  `git-safe` reports foreign staged overlap or a HEAD race, stop; do not
  reset, restage, retry in a loop, or delete lock files. Use a worktree or
  ask the owner.
- A worktree branch is the handoff artifact. Integrate finished branches one
  at a time in the primary checkout and rerun checks after updating each
  branch; never merge several agent branches blind.
- Remove finished task worktrees from the primary checkout:
  `node _tools/agentwt.mjs remove <task-slug> [--delete-branch]`.
  The remover unlinks dependency junctions before deleting files. Use
  `--delete-branch` only after integration, and `--force` only for your own
  worktree because it discards uncommitted files there.

## Rules of the road

- Every procedurally baked map bin (`maps/<name>.bin`) must ship with its
  committed bake recipe: `_tools/mapbake/gen<name>.js|ts|py` with seeds and
  parameters pinned inside the file (or an exact documented invocation in a
  header comment). Never commit a generated bin without its generator - a
  bin with no recipe is untunable and will eventually be reverse-engineered
  or thrown away. Conversions of real-game maps (oacmp*, raindance, ...) are
  exempt but need a header note or doc naming their source.
- Server owns every interactive outcome; clients send claims/intents.
  Client-only interaction is decor or a bug.
- Non-player objects never stream positions - broadcast state EDGES +
  committed snapshot; both ends replay the same sim.
- Cheap is a feature: events over streams, distance-tiered sends, staggered
  AI buckets, only provably-safe skips (no unfair misses).
- `.agents/memory/` - read it, and append when you screw up or make a
  non-obvious call. `corrections.md` = "got this wrong → rule";
  `decisions.md` = "chose X over Y because Z". One line each, append-only.
- Drive-wide file lookup: `C:\Users\JPrice\bin\es.exe <pattern>` (Everything
  CLI - instant, indexed; use it instead of scanning drives for reference
  installs or tools).
- Tribes reference installs (real scripts, mine these for tuning values):
  T1 scripts `C:\Users\JPrice\Downloads\[Tribes 1]\Tribes 2015\base\scripts\`
  (e.g. chaingun `muzzleVelocity=425, inheritedVelocityScale=1.0`);
  T2 `D:\[Games]\Tribes2\GameData\` (base + `Classic\scripts\weapons\`);
  T:V `D:\[Games2]\VUGames\Tribes Vengeance\`; T:A
  `C:\Users\JPrice\Documents\My Games\Tribes Ascend\`;
  `D:\[Games]\Steam\steamapps\common\Tribes`;
  Legions Overdrive
  `C:\Users\JPrice\Downloads\[ARCHIVE]\2024.01.05\Legions\game\`
  (Torque datablocks under `server\game\dataBlocks\weapons\`). In-repo
  writeups: `_reference\tribes-physics`, `_docs\reference\tribesxt`.
- Comments say WHY, not WHAT. No secrets. No push. Commit per settled
  topic only. Pre-commit refuses commits under 50 changed lines - batch
  small fixes; a deliberate focused fix uses `git-safe --allow-small`.
  Windows+Git Bash: `cmd //c "taskkill /F /PID <pid>"`.
- Typography is ASCII-only repo-wide (comments, docs, strings, HTML):
  no em/en dashes (U+2013/U+2014/U+2015), smart quotes, U+2212 minus,
  U+2026 ellipsis. Two tests enforce it:
  `dashWatch` (raw en/em-dash count per .ts under shared/+client/src+server_bun/src)
  and `copyWatch` (mojibake glyphs inside string literals + .html tag text);
  `tests/*Baseline.txt` pins both at zero - any glyph is a failure. The
  2026-11-25 sweep (35k glyphs, commit 534d7d8f) used
  `_tools/devin_scratch/desweep.mjs` (`--write` applies, dry-run default);
  it skip-lists the watch files that carry the glyph set deliberately.
  Mojibake bytes (`â€"`, `â†'`, `Â°`) count as violations too - fix, don't pin.
- Every report, doc, or changelog entry that cites a measurement,
  profile, or test result MUST name the script, command, or source file
  that produced it (e.g. `_tools/profload.ts --cpuprof`, `bun test
  tests/netbot/`). Numbers without provenance are not allowed.
- Do NOT stash, revert, or delete work you did not create. Other agents
  may be working in the same tree - their uncommitted changes are not
  yours to move. You may stash your own work when needed; stashing or
  reverting anyone else's requires explicit user permission. If unsure
  who owns a change, ask before touching it.
- Scenario tests: one file per scenario under `tests/scenarios/` using
  `harness.ts`. Sim-time ≠ wall-clock - `pin()` clears spawn protection,
  drive sims via `step(dt)`.
