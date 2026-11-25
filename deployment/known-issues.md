# Known issues, verification status, and repo state

Scope: what is open, what is verified, and what changed in the repo but is not committed.
Index: `readme.md`.

## Open issues

- **Session reject benches WebTransport: FIXED in code, not verified live.** A server
  `sessionRejected` (stale token, id claimed) used to bench a healthy WT tier for 30 s. `tiers.ts`
  now marks a session as rejected and skips the bench. Check the logs in a live join: a reject
  should not produce `session flapped — tier benched`.
- **Headhunt token sources (verified 2026-10-24).** Tokens come from player deaths: a victim's
  held tokens scatter from the corpse with the victim's velocity, plus a bounty coin
  (`roomScore.ts`, headhunt branch of the player-kill path). Tokens also come from a carrier
  leaving the room (`Room.ts`). Creature kills drop tokens too, but creatures are off, which
  does not remove headhunt tokens. An earlier note claimed otherwise; that was wrong.
- **Headhunt tokens: unverified.** Tokens now launch from the corpse with server velocity
  and tumble on the shared integrator. Deployed, not yet confirmed in a live round. Look for
  tokens arcing and falling rather than snapping down. If they still snap, capture
  `pickupSpawn` messages (with `vel`) and nugget logs.
- **Death desync: unverified.** Client-predicted death (`killLocal`) could leave `isDead` stuck
  when the server disagreed. Mitigation: `Player.deadConfirmedByWire`, and a server hit on a
  predicted corpse revives the seat (`game/net/players.ts`). Not verified live.
- **Remote ghost offset on WebTransport.** `ghosts.max` reached 51 m on fast movers, mostly on
  the wire-to-ghost gap (`wg`). Tracked in the netcode audit. Re-measured 2026-11-05 after the
  `remoteDeployables` flash-bind fix (`ghostsoak.ts --secs 120 --bots 12 --map lagoon --net wt`,
  commit 8b0e3e26): `rg` p95 0.19 m / max 1.9 m, `rw`/`wg` p95 ~9 m / max ~31 m — the spawn
  exceptions were spamming the remote-entity path; still worth a WAN re-check before beta.
- **Hit-desync logs:** `[StateHash] DESYNC DETECTED` appears on death edges, as in the
  2026-10-24 diagnostic dump (`isDead: client=true server=false`).

## Verification status

| Check | Result | Date |
|-------|--------|------|
| Client `tsc --noEmit` | clean | 2026-11-05 |
| Server `bunx tsc --noEmit` | clean | 2026-11-05 |
| Full server `bun test` | 1573 pass, 0 fail — `capper run > real T2 Katabatic stands` fixed 2026-11-05 via MPC arrival-impact pricing (see changelog) | 2026-11-05 |
| Client `vitest run` | 683 pass, 0 fail — the `workerTransportDrain` failure is gone (fixed by intervening commits) | 2026-11-05 |
| Client `oxlint src` | exit 0, warnings only (main.ts complexity cluster is the bulk) | 2026-11-05 |
| `bash _tools/check.sh` | not run this cycle; rootcheck verified green standalone | 2026-11-05 |
| WebTransport browser handshake to `play.jprice.app:443` | READY | 2026-10-24 |
| WebTransport live match (direct IP) | 14 bots, ~48 ms ping, 5% loss, held through respawns | 2026-10-24 |
| Headhunt token behaviour live | not done | - |

Historical: the Katabatic/peaks capper failures closed 2026-11-05 — the
root cause was fall-damage transit (5-8 strikes at 45-77 m/s per leg on
katabatic; the capper's route was mechanically correct, it simply died).
The MPC beam in `botMpcSearch.ts` now accumulates predicted T1
fall-damage along each plan (`scratch.landingImpact` per tick, T1
25 m/s floor, 0.005/m scale) and hard-vetoes plans past ~45% of a bar
(`IMPACT_DEATH`), with lighter hits free — verified on all three
capRun maps: peaks caps (grab@214.5 passV=43.6), dunes caps
(grab@67.6 passV=28.6), katabatic caps (grab@84.7/63.9 carry ~104-118s,
avgSpeed 18-19 m/s, full `bun test` 1573/0). The bot-side passFlag gate
(`botBrain.ts`) now refuses backward handoffs — a pass to a mate parked
at the stand being left is a fumble, not a handoff.

## Uncommitted repo changes from this work

> Historical (2026-10-24 snapshot) — superseded; see `git status` for the
> live tree. The casing note below is resolved: git tracks `deployment/`
> lowercase consistently.

Server (`server_bun/src`):
- `roomScore.ts`: headhunt creature-drop tokens launch from the corpse with velocity.
- `RoomPickups.ts`, `Room.ts`: the pickup snapshot carries `vel`.
- `config.ts`: `wtAdvertisePort` (`FPS_WT_ADVERTISE_PORT`).
- `serverRoutes.ts`: `/wthash` advertises `wtAdvertisePort`; `/ping` route.

Client (`client/src`):
- `entities/Nugget.ts`: `relaunch`, `atRest`.
- `game/net/pickups.ts`: server velocity replaces local spread; re-spawn handling.
- `entities/Player.ts`, `game/net/playerKill.ts`, `game/net/players.ts`: `deadConfirmedByWire`.
- `main.ts`: URL pinning, `reviveLocal` guard.
- `core/params.ts`: `/pub/` and `/jp/` path aliases.
- `networking/endpoints.ts`: `NAMED_SERVERS`, explicit `ws(s)://` and `https://`.
- `client/public/server.json`: default `https://play.jprice.app`.

Docs: `DEPLOYMENT/`.

Other files in `git status` were modified before this work. Do not stage them with this change.

Folder casing: git shows `deployment/` as untracked; the docs live in `DEPLOYMENT/`. On Windows
these are the same folder. Pick one casing before committing.

## Before committing

1. `cd server_bun && bun test` (full suite)
2. `cd client && ./node_modules/.bin/tsc --noEmit`
3. `cd client && ./node_modules/.bin/vitest run`
4. `bash _tools/check.sh` (the repo's definition-of-done gate)
5. Review the diff and the file list above.

## Ops metrics path (2026-11-25) — `/metrics` is per-worker, not fleet

The fleet master (`:8000`) serves `/health` + `/rooms` only — `/metrics`
there 404s with `{"error":"not found"}` (fleet.ts:311), which reads as a
broken route but is correct routing. Worker metrics live on the worker
ports directly: `localhost:8001..800N/metrics?key=$FPS_ADMIN_TOKEN` on
the box (loopback-only gate — the key alone doesn't suffice from outside,
which is the intended hardening).

Reading the loss/shed numbers: `bandwidth.tickFramesDroppedPerSec` +
`tickFramesHeldPerSec` inside each worker's snapshot. **`bandwidth` is
`null` when every room hibernates** (zero humans AND zero spectators —
the tick loop skips, so there is literally nothing to measure); it is
not a broken counter. Correlate client-reported loss with shed only on
snapshots where `humans > 0`.
