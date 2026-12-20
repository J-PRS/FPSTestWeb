# Remote skill tells - wire appraisal for enemy-visible mobility FX

2026-12-19. Follow-up to the local juice pass on blink/sprint/warp
(`playerHooks.ts`, `effects/fovFeel.ts`). Local players now get the full
send; remote observers see nothing - a blinked player just appears
elsewhere, a sprinting player looks like a fast walker. This doc appraises
what it takes to give opponents a readable tell.

## Current state

- All skill FX are client-local `player.on*` hooks
  (`client/src/game/playerHooks.ts`). Nothing reaches the wire.
- `skillUse` is inbound-only: client claim -> server verdict via
  `claimAck` (`server_bun/src/wire.ts:524-532`,
  `MessageHandler.ts:169`). No broadcast exists.
- Sprint state IS already replicated: the input stream carries
  `sprint: this.skills.sprinting` (`client/src/entities/Player.ts:880,902`)
  and `remoteInterp.ts:1249` already mirrors the sprint motor off
  `wireMoveSprint` for remote players.
- Status toggles (cloak/shield/mend) ride `status.bits()` in the same
  input packet - likely already visible remotely; verify before adding
  anything for them.

## Design: emit on ACCEPT, not on claim

The broadcast must fire when the server ACCEPTS a claim, not when it
receives one:

- Forgery-safe by construction: a forged `skillUse`/`markTeleport`
  produces no remote FX, same property the whole claim system is built
  on.
- Covers server bots for free: `ServerBots.applySkill`
  (`server_bun/src/ServerBots.ts:369`) executes bot skills with no client
  claim - relaying claims would show human blinks and hide bot blinks.
- The accept edges already exist: `skillUse` verdict accept (dash, warp
  throw, instant skills), `markTeleport` accept (blink transit + warp
  landing - the server knows a teleport happened when it validates the
  move claim).

## Proposed shape

1. `shared/worldModel.ts` + `server_bun/src/wire.ts`: declare a
   `playerSkill` broadcast `{ id, kind, seq? }` - volatile lane,
   cosmetic-only, no rewind/ledger needed (it is not hit-relevant).
2. Server emits on accepted `skillUse` / `markTeleport` (and bot skill
   execution): ~30 lines across MessageHandler/RoomMoveSim/ServerBots.
3. Client `netHandlers` routes it to the `RemotePlayer`; FX reuse the
   existing world-space vocabulary (implosion/conduit/shake already work
   at remote positions).
4. Scenario test: broadcast fires on accept, silent on reject.

Estimate: half-day-ish including the remote FX pass - the edges +
snapshots pattern and claim-ack funnel already exist; the fiddly part
is mapping each accepted claim to the right FX kind at distance.

## Open design question: full vs reduced remote FX

Remote observers should get a tell, not the full light show - ten
players blinking with implosions + beams + blasts is unreadable and
expensive. Recommend a reduced kit per kind:

- blink: small implosion at origin + brief azure streaks along path
- warp throw: short mint streak; warp land: implosion + small blast
- dash: speed-line flick + dust kick
- sprint: NO event needed - `wireMoveSprint` edge + observed speed is
  enough; remote foot-dust spawn keyed off the same edge

Sprint is the freebie: zero protocol work, client-only watcher on
`wireMoveSprint` transitions.

## Non-goals

- No rewind/lag-comp integration - cosmetic tells don't adjudicate hits.
- No per-skill cooldown echo - clients already infer cooldowns from FX
  cadence; a rejected claim simply produces no FX.
- Status channels stay as-is unless the audit shows they don't replicate.
