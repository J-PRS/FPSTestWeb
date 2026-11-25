# server_bun - Agent Guide

The authority. If a client's claim and the sim disagree, the sim wins.

## Commands

```bash
bun test                    # gate: must stay green before commit (~50s)
FPS_SOAK=1 bun test         # + netbot real-socket soaks, simClock 30s,
                            # sessionFuzz, fastSoak (~3min)
bun test tests/scenarios/   # staged gameplay interactions
bunx tsc --noEmit
bun src/server.ts           # run (FPS_PORT, FPS_MAP, FPS_SBOTS,
                            # LOG_LEVEL, FPS_MOVE_AUTHORITY, FPS_ICE_SERVERS)
```

## Map

- `Room.ts` + `room*.ts`/`Room*.ts` - match container + sim cluster
  (RoomMoveSim, RoomProjectiles, RoomFlags, RoomPickups, RoomDeployables,
  RoomArena, roomScore/roomMatch/roomFactory/roomSwitch/roomFlagPlacer);
  wires sims + the damage funnel.
- `CombatHandler.ts` + `combat*`/`envClaims`/`hitLedger`/`killFeed` - 
  outcome adjudication (intents, respawn, killFeed). Combat claims are
  refused on dedicated (`claimsAccepted=false`); the residual
  `claimLedger` path stays for P2P hosts + ambient heals.
- `moveClaims`/`moveJudge`/`rewind`/`claimLedger`/`validation` - 
  movement-claim adjudication.
- `bot*.ts`/`ServerBots`/`superBot`/`serverSenses`/`serverAttacks` - the
  bot army (brains, arsenal, routing, roster, commands).
- `TickLoop`/`tickHelpers`/`tickRecords`/`simClock` - tick pipeline.
- `MessageHandler`/`ConnectionManager`/`SessionManager`/`Rtc*`/`Wt*` - 
  transports: validation → sim → broadcast.
- `BallSim`/`CreatureSim`/`creature*` - ambient entity sims.
- `wire.ts` + `shared/worldModel.ts` - every entity kind declares its
  wire shape once; emits generate, inbound packets/intents/envelopes
  shape-check at dispatch. New fields go in the declaration, not
  hand-built payloads.
- `tests/scenarios/` + `harness.ts` - one staged interaction per file.

## Rules

- Every damage/despawn path funnels through one place - no private
  health writes; `applyDamage` is silent, callers emit the wire events.
- Sims step deterministically: no `Date.now()`/wall-clock decisions;
  tests drive `step(dt)`. Respawn timers are the known wall-clock edge.
- `bun --watch` does NOT reload `../shared/` - but `dev-watch.ts` (the
  supervisor that actually runs the child) watches shared/ + src/ and
  respawns after a 30s debounce; `curl http://127.0.0.1:8000/dev/shutdown`
  forces it immediately. Don't taskkill - the supervisor respawns anyway.
