# Upheaval Candidates Ledger

Ranked architectural-change candidates. Accepted ≠ shipped - it means the
argument held; implementation is a separate decision. Rejected entries stay
recorded so they're not re-argued without new evidence.

## Authority models in the game (the map)

| Concern | Who sims | Who decides | Wire shape |
|---|---|---|---|
| Movement | server (`RoomMoveSim` shadow) | server | inputs up, tick/correction down |
| Remote replicas | server | server | tick/interp, no claims |
| Projectiles (local) | client | **client claims, server validates** | shot/aoeShot claims + ledger |
| Deployables/pickups/flags/creatures | server sims | server | state edges + replica hash |
| Heals/env-damage | client claims | server validates | claim + verdict |

The outlier is local projectiles: the only interactive outcome the client
still *decides* rather than predicts.

## Candidates

### C5 - One world model: every entity kind is a shared sim + declared lane (UPHEAVAL MAX)
- **Status**: PROTOCOL SPINE LANDED (2026-10-08) - the wire half of the
  end state is done: all seven entity kinds declared in
  `shared/worldModel.ts`, every server→client payload generated from
  declarations, inbound intents+packets+rosters+envelopes shape-checked
  at dispatch, replica hashes generated from `kind.fields`, conformance
  suite (44 checks) pins declaration↔union↔codec, and `claimsAccepted=
  false` refuses remaining combat claims on dedicated. P2P hosts run
  RoomMoveSim + RoomWeaponSim so peer reports are judged, not trusted.
  What remains of the end state: the client-side mirror - replicas
  still hand-build objects from wire rows rather than consuming the
  declaration (generated `kind.make()` + replayed sim = the
  "Room-as-replica" lead below). Server-side claim layer is residual:
  ~50 lines of rewind util + skill adjudication, all combat claims
  refused at the gate.
- **Evidence update (2026-12-07, the WYSIWYG measurement session)**: the
  claim layer's cheat ceiling is now measured, not architectural: with the
  spacetime gate, painted-claim forgery margin compressed to ~1-3m of
  spacetime proximity beyond honest geometry (was unlimited-temporal).
  Zero honest-band casualties across all prod measurement. This WEAKENS
  C5's security argument for killing the claim layer - validated claims
  can be made tight. Unaffected: the lane-drift bug-class argument (eight
  changelog entries in one week, same class) and the authority-asymmetry
  argument, which are about maintenance cost and model coherence, not
  security. The session also produced the harness/probe infrastructure
  (lockstep replay, spacetime scan, wiregap/trajDiv measurement) that a
  C5 pilot would need for verification regardless of the decision.
- **Status (prior)**: RANKED #1 under "effort doesn't matter, end state must be
  maximally clean + robust" (2026-10-07). Subsumes C1 (entry slice) and
  C4 (the lane registry this makes non-optional).
- **The end state**: `shared/` holds the sims for EVERY interactive
  entity kind - players, projectiles, balls, creatures, deployables,
  pickups, flags, heals/damage. The server runs the authoritative `Room`.
  The client runs the same `Room` as a predicted mirror: local entities
  predicted, remote entities replayed from edges, everything presented
  from one codepath. Nothing interactive is client-decided; nothing
  visual is wire-decided.
- **One wire vocabulary for all kinds**: each kind declares itself ONCE - 
  `{ simFields, edgeFields, echoFields, spawn edge, gone edge, localMap }`.
  sim/edge/echo channels already exist as a concept in
  `FIELD_CHANNELS` (stateHash.ts) - C5 makes the declaration the *only*
  implementation. Spawn/tick/gone/hash/diff are generated per kind from
  the table; no per-kind protocol fields, no per-kind hash body, no
  per-kind compare block.
- **What dies (counted)**:
  - The entire claim layer - ~2,750 lines (server 1,906 + shared ~350 +
    client ~500): shotClaims, combatAoe, combatBlast, claimLedger×2,
    envClaims, CombatHandler, combatCharge, impact.ts claim senders.
    Every reject-warn class measured in the census dies with it - the
    code can't express a client-outcome claim anymore.
  - Five hand-written replica lanes (~200 lines × seams): one
    kind-table + one generated compare/diff/report replaces
    stateDebug's five blocks, stateHash's five bodies, TickLoop's five
    computations, protocol's parallel hash/fields slots.
  - The "Nth copy of a lane-drift bug" class (changelog 2.156, 2.160,
    2.161, 2.163, 2.165 - 2.169 - eight entries in one week, same class).
  - The claim-vs-sim authority asymmetry: movement's predict/reconcile
    becomes the ONLY model in the game.
- **What stays**: server authority over every outcome (invariant);
  client prediction of everything local-visible (WYSIWYG mandate);
  per-kind *content* (a flag isn't a ball - the table declares the
  difference, the machinery doesn't).
- **Costs (honest, even when effort is free)**:
  - Every entity kind must now satisfy `shared/` determinism - no
    ambient time/RNG, seeded everything. Kinds that currently cheat
    (client-decided projectile spawns, any Math.random in sim reach)
    must be made deterministic or declared non-sim. This is the real
    gate, and it's also the benefit: determinism becomes enforceable,
    not aspirational.
  - Client CPU grows: full local mirror of the world sim. Soak-proven
    for 16 bots; needs a measured budget for full-lobby scale.
  - Wire shape changes - a protocol generation boundary. Old
    clients/servers can't mix across it; the game ships client+server
    together so this is a versioned cut, not a compat problem.
  - Predicted-mirror adds a desync surface movement already manages
    (correction/replay) - C5 inherits that machinery for every kind,
    which is exactly why it's robust: ONE correction path, not N.
- **Sequencing**: C1 is the first slice of C5 - BoltLauncher through
  `RoomProjectiles.spawn` proves "server-sims + client-predicts" for the
  hardest kind (fast, bouncy, player-owned). Then kind-by-kind table
  adoption; claim-layer modules deleted last, when nothing calls them.
- **Falsifier**: if any interactive kind turns out to *need*
  client-decided outcomes (a latency argument prediction can't cover),
  C5's universal claim is falsified - that kind stays a declared
  exception in the table, and the table still wins.
- **PILOT LANDED 2026-11-26**: wire-driven bouncy replicas, GL (wt5)
  first slice - replicas in authority rooms skip terrain contact
  resolution entirely; server bounce keyframes own every reflection.
  Measured: wt5 traj divergence 3.0m -> 1.4m (= predicted terminal
  overshoot, transient), zero >8m outliers, no new census classes.
  Gated per-weapon (`p.wireDriven`); offline + other weapons unchanged.
  Upgrade path: extend to wt14 cannon/mortar/flak terrain lanes, then
  surface-clamp the render mesh to hide the keyframe-transit clip.
- **MIRROR PILOT LANDED 2026-11-28**: pickups are the first kind whose
  sim is genuinely shared - `shared/tumble.ts` is the ONE integrator,
  consumed by both RoomPickups (authority) and Nugget.serverTumble
  (replica). Until this, the loop was hand-mirrored and every fix had
  to land twice (the 2026-11-28 hover-gem settle gate was the last).
  The pilot's falsifier fired immediately, validating the extraction:
  the first convergence test exposed a limit-cycle energy pump the
  mirror had faithfully reproduced in both copies - impact vy measured
  post-gravity-chop fed every bounce +0.63m/s, so sub-cell bounces
  never damped and flat-ground tumbles NEVER settled. Fixed once, in
  the shared sim (pre-gravity impact speed + restCap). Proof:
  server_bun/tests/tumble.test.ts (8 tests: ground-only settle, hover
  regression, determinism, partition insensitivity, zero-vel no-op,
  settle/cell callback contracts). What dies: the nugrest mirror-drift
  maintenance class for pickups - one edit now, not two. Next mirror
  candidates by the same shape: flag returns/tosses, deployable
  settle physics, ball bounces.
- **Mirror scoping (2026-12-07)**: balls and flags are already mirrored -
  shared/ballSim.ts (397 lines) and shared/flagGoals.ts are consumed by
  both client and server. The residual mirror candidate is deployable
  settle physics alone: RoomDeployables + client Deploy* entities have no
  shared sim file. Scoping verdict: a real architectural build (settle
  physics spans terrain contact, sockets, chaining), not a mechanical
  extraction - pilot candidate when a dedicated window opens.
- **REST-MIRROR PILOT STEP 1 LANDED 2026-12-08**: the rest-height
  resolution (inside-solid lift, chord-augmented floor, support ray,
  PLANT_FLOAT snap band) extracted verbatim into shared/deployRest.ts;
  server RoomDeployables.groundY is now a one-line delegate. Zero
  behavior change by construction - same operations, same order, 1797
  server tests green incl. 5 new contract tests pinning the band/lift/
  ray rules. Step 2 (the risky half, NOT done): client pod seating
  adopts the same function - blocked on the data-source reconciliation,
  because the client queries rendered mesh geometry while the server
  queries collider boxes. That divergence is itself the bug class the
  mirror kills, and it must land alone.

### C1 - Kill the combat claim layer (server-simmed projectiles)
- **Status**: LANDED 2026-10-01 (was the entry slice of C5) - 'shot' wire
  claim deleted end-to-end; shotFired intent is the only path; all bodied
  weapons server-simmed (burst pellet-index echo binding; proxy/satchel
  server sticks). Only true hitscan (melee/LG/repair/healbeam/slam) +
  armed deployables remain on claims. Residual claim layer: ~50 lines of
  rewind util + skill adjudication (see C5 status).
- **Model collapse**: projectiles join movement's predict/reconcile - 
  client predicts a shell locally on fire intent, server sims truth,
  outcomes broadcast. One sim, no adjudication.
- **Pain surface (measured, 2026-10-07 run)**: ~1,900 lines server-side
  (shotClaims 301 + combatAoe 236 + combatBlast 356 + claimLedger 304 +
  envClaims 113 + CombatHandler 531 + combatCharge 65) plus ~350 shared
  claim-validation lines and ~500 client claim-side lines (impact.ts 501,
  claimLedger 176). Warn census from the user's live log: `projectileId:
  invalid or oversized` (recurring), `flight blocked by structure`,
  `end ~1000m beyond reach`, `no known projectile - spawn claim never
  arrived` (+16 suppressed), `fire rate (flood: 4/s)`, `dropped deferred
  claims`. Every one of these categories is a claim-model disagreement
  that cannot exist when the server sims the shell.
- **Feasibility confirmed**: `RoomProjectiles.spawn(ownerId, weaponType,
  origin, dir, ownerVel)` already sims owner-class shells authoritatively
  and already broadcasts `projectileCreated` - bots ride it today. The
  human pilot is a re-route, not a new system.
- **What dies**: `shot`/`aoeShot` claims, claimLedger (both ends),
  deferrals, `validateAoeClaim`, projectileId plumbing, every reject-warn
  class, the shotId nonce pairing.
- **What stays predicted (WYSIWYG mandate)**: local shell spawn/arc/
  blast, blast knockback on everyone, self-splash, hitmarker+numbers.
  Only the *outcome declaration* (damage/kill/exclude math) moves to the
  server sim - feedback fires on predicted contact and reconciles.
- **Costs**: hit-confirm ≤ half-RTT (predicted feedback covers it);
  server CPU sims all live shells (bounded, soak-proven); predicted→server
  shell reconciliation keyed on the spawn echo.
- **Pilot** (done - generalized to every bodied weapon 2026-10-01): one weapon class (BoltLauncher) server-simmed end-to-end - 
  human `shotFired` → `RoomProjectiles.spawn` → outcomes broadcast;
  client keeps its predicted shell + feedback, drops the `shot`/`aoeShot`
  senders for that class only. Observable verdict: shot/AOE reject warns
  for that class reach zero; `shotRejected` can't exist for it.
- **Rollback cost**: low - claim path stays wired, gate per weapon class.
- **Ponytail/ultra pass (2026-10-07)**: pilot shrunk to three gates - 
  (a) server `shot` handler: BoltLauncher → `room.projectiles.spawn`,
  skip validation; (b) client: BoltLauncher → skip sendShot/sendAOEShot,
  predicted shell unchanged; (c) ~15 lines stamping the
  `projectileCreated` id onto the nearest unmatched predicted shell.
  No flag config, no reconcile framework, no pairing ledger - the nonce
  existed to join two claims and there's only one shell now. Everything
  else in the claim layer stays loaded but dead-for-Bolt until the pilot
  proves out; then it's deletion, not migration.

### C4 - One replicated-lane implementation (unify the 5 hash channels)
- **Status**: SUBSUMED BY C5 (upheaval-max, 2026-10-07). Under effort-
  free ranking the "wait for the next bug" laziness argument flips: the
  kind-table is no longer speculative dedup, it's the canonical shape of
  the world model - every lane *must* declare itself once or it isn't a
  kind. C4's evidence (five live drift fixes in a week) stands as proof
  the hand-written-lane approach can't stay.
- **The duplication (measured)**: five near-identical implementations of
  "server edges → local replica map → lane hash → streak-hysteresis →
  per-id diff → warn". `shared/stateHash.ts` has 5 ~15-line hash bodies
  (~85% identical FNV-sum, differing only in field selection - correctly
  per kind). `client/core/stateDebug.ts` has five ~35-line
  compare-and-report blocks (lines 328 - 480, ~170 lines, differing only in
  local-map extraction + diff formatting). TickLoop repeats the five
  computations; protocol.ts carries 5 parallel `*Hash`/`*Fields` slots.
- **Why the class is live, not theoretical**: changelog 2.156 (deploy
  hash semantics fabricated client-side), 2.160/2.161 (deployGone/cull
  missed own plants - two separate lane copies), 2.163 (deployFields diff
  added to one lane at a time), 2.167 (ballFields added as the fifth
  copy). Every fix lands on ONE lane's copy of the pattern - the bugs
  re-bloom on the next lane.
- **The upheaval**: a lane *declaration*, not five bodies - 
  `{ compute(map), extract(world), diffEntry(fields) }` per kind, one
  shared compare+streak+report loop, one wire slot shape (`replicaHashes:
  Record<kind, {hash, fields}>` instead of five named slots). Server side:
  one `emitReplicaLanes()` in TickLoop replacing five computations.
- **What dies**: ~200 duplicated lines across the four seams; the
  "add kind K" cost drops from touching 4 files/5 codepaths to one table row.
- **Costs**: per-kind diff formatters must survive as data (they're the
  semantic payload - e.g. creature `state` churn vs deploy `owner`);
  wire shape change needs a compat story or a protocol bump.
- **Pilot**: fold the two *most recently diverging* lanes (deploy + ball)
  onto a shared `checkLane` driver inside stateDebug only - proves the
  table shape without touching the wire, then expand.
- **PILOT LANDED 2026-11-24**: deploy + ball lanes folded onto
  `runHashLane` in `stateDebug.ts` - each lane now declares
  `{kind, extract, perKey, warnWhy, transientWhy}`; hash →
  mismatch-gated `kindFieldDiffs` → detail → `laneCheck` runs once.
  Creature lane stays hand-written (its diff-heal is extra duty, not a
  compare); flag/pickup are next (they're already thin - no fields).
- **EXPANSION LANDED 2026-11-24**: all five fidelity lanes now fold onto
  `runHashLane` - flag + pickup as plain declarations (flag keeps its
  `states=` detail via `spec.detail`), creature via two new spec hooks:
  `onDiff` (its replica-label heal is extra duty on a field diff, not a
  compare) and `perKeyFrom: 'values'` (escalation keys on id+field+value-
  pair so healthy state cycling stays quiet). Remaining: server-side
  `emitReplicaLanes()` + the `replicaHashes: Record<kind,...>` wire-slot
  unification (needs a compat story).

### C2 - Full lockstep / GGPO input-only netcode
- **Status**: REJECTED - trades working authority-by-construction for a
  worse desync model (every desync becomes everyone's problem); the game
  already owns a stronger model on its busiest lane.

### C3 - Sim-in-a-WebWorker
- **Status**: REJECTED as upheaval - moves jank, doesn't remove a failure
  class; adds a serialization boundary on shared types.

### C7 - Session continuity: a reconnecting client never leaves the world (reconnect cure)
- **Status**: R0 AUDIT 2026-12-20 (2026-12-20_C7_R0_AUDIT.md) - server
  reclaim convicted in-place by code; input-seq rebase hole found
  (client seq restarts at 1, server watermark survives, no rebase in
  either direction); production netbot fleet now drops sockets every
  5min/bot for continuous reclaim evidence. R0 CLOSED same night:
  input-seq rebase (ee0e36fa) + position-seq rebase (de86ea77) shipped,
  harness simulates fresh-page rejoins (drop-churn resets both seq
  spaces), zero corrections/rejects across continuous 2min reclaim
  cycles. Server-side continuity proven; what remains is the client
  rebuild path below - that is R1. Prior ranking note:
  (wt flap at t=322s). First cover-slice landed same day (a8090362:
  mid-game session veil + fast first retry) - that is the bandage this
  candidate retires, not the cure.
- **The diagnosis**: the client has no concept of "same world, resumed".
  Every gameState is processed as world-REPLACEMENT through the cold-join
  path: terrain swap re-evaluated, compileAtSpawn re-fired, wire roster
  cleared on disconnect, remotes reseated wholesale, body restored by
  journal replay, rosters rebroadcast per rejoin. Industry standard
  (Photon Quantum buddy-snapshot, Source-engine baseline model, the
  gamedev.net consensus): reconnecting entities reconcile IN PLACE by
  id - the resync snapshot is just "an update for every object", and
  joining/respawning/reconnecting share one upsert path. We instead have
  two paths: the living tick path (reconcile, cheap) and the gameState
  path (rebuild, expensive) - and reconnect rides the wrong one.
- **Pain surface (measured in the 18:22 dump)**: 76+31+26ms render-stall
  compile burst at rejoin; born{Mesh:x95} then born{Mesh:x229} rig
  rebirths; same bots 'Player joined' 3x inside 40ms (roster replayed
  per join-pass); input ledger reset (inputSync re-emitting at seq 5,
  server consumed 0 - fresh-seat evidence); victimhit-big d=Infinity
  (shells voided); PICKUP DESYNC spamming every tick for minutes after;
  14fps sustained for seconds post-rejoin; jitter 810ms (the rejoin
  burst starving the replacement lane - the flap-loop amplifier).
- **The upheaval**: gameState gains a room-instance identity (server
  mints roomEpoch per Room construction; the frame carries it). Client
  keeps the world it already has when roomEpoch+terrain key match the
  resident world: gameState degrades to a big RECONCILE pass - per-kind
  roster upsert/reap through the SAME replicas.ts lifecycle the tick
  path uses, local body corrected through the SAME correction path as
  any server echo, no terrain swap, no compileAtSpawn, no veil-worthy
  rebuild. A genuinely different world (room hop, match restart, server
  reboot without handoff) still takes the rebuild path - but now as a
  detected, deliberate transition, not the default.
- **What dies when complete**:
  - The rejoin burst as a class: no same-world terrain re-swap, no
    recompile storm, no remote reseat whiplash (remotes that never left
    the wire roster are never re-anchored).
  - The massive-rewind class: seat reclaim becomes provable (epoch
    match + server grace re-key), so the body corrects by meters, not
    by spawn-reset + journal-replay seconds.
  - The permanent post-flap desync classes (pickup lane convicted in
    the dump): a reconnect that never dropped the replicas has nothing
    to re-converge - the heal loop only ever handles genuine edge loss.
  - The flap-loop amplifier: no rejoin burst -> no main-thread
    starvation -> the replacement lane survives its own birth.
  - Long-run: the double-path itself. gameState-as-reconcile IS the
    tick path's upscale; cold join becomes the same pass over an empty
    world. That is the Room-as-replica open lead (above) with the
    reconnect case as its forcing function.
- **Costs (honest)**:
  - Reconciliation bugs change sign: today a stale replica is cured by
    the rebuild scorched-earth; under continuity it must be cured by
    the lane heal loops. Those loops have known convergence gaps (the
    pickup permanence) that MUST close first or the cure is a
    regression - sequenced as R3 below for exactly this reason.
  - Server reboot WITHOUT handoff (crash, deploy) must mint a new
    epoch and clients must detect it - a missed epoch mismatch is the
    worst-case silent divergence. The dev-watch handoff path already
    carries state; epoch rides it.
  - Veil timing gets subtler: same-world reconnects should mostly never
    veil at all (sub-second fades cover the rare slow ones); the veil
    remains for genuine world transitions.
- **Sequencing (smallest-true pilots, each independently shippable)**:
  - **R0 - measurement (hours, no behavior change)**: reproduce a flap
    against the dev server with server+client logs; convict or acquit
    seat reclaim (does the server re-key the grace seat, or mint fresh?
    the consumed-0 input ledger says fresh - find out why). Log the
    terrain-key components when a same-file swap fires (which of
    tex/sky/scale actually differed). No fixing what isn't measured.
  - **R1 - roomEpoch + same-world fast path**: server stamps roomEpoch
    on gameState (+2 lines wire shape, protocol is versioned together).
    Client: matching epoch + terrain key -> skip terrain swap, skip
    compileAtSpawn, skip remote purge/reseat, treat pickup/flag/deploy
    rows as pure roster input. Observable verdict: same-room flap in
    the soak produces ZERO 'Terrain swapped'/'joinCompile' lines, no
    born{} mesh burst in renderStalls, remote mesh census flat.
    Rollback: revert the fast-path gate, rebuild path still exists.
  - **R2 - seat reclaim proof**: whatever R0 convicts, fixed so the
    rejoining seat keeps position/input-ledger/score. Observable
    verdict: post-flap inputSync continuity (consumed > 0), restore
    replay bounded by blackout duration, no spawn-reset.
  - **R3 - lane convergence closure**: the pickup mirror permanence
    root-caused and killed (mirror divergence vs nonug vs heal-loop
    starvation - the three suspect classes are enumerated in
    stateDebug's pickup detail payload; the dump convicts which). Gate
    for R1's generalization: continuity depends on these loops.
  - **R4 - reconcile-in-place generalization**: gameState players rows
    upsert through the tick path's own remotePlayer upsert; the
    rebuild path shrinks to world-transition-only. This is the slice
    that overlaps C5-mirror - sequence after it or fold in, whichever
    lands first.
- **Falsifier**: if measurement (R0) shows the pain is NOT the rebuild
  path but something continuity can't touch (e.g. the server genuinely
  lost the room - full restart with no handoff), the fast path is dead
  code for exactly the case that matters and the candidate re-scopes to
  server state handoff durability instead.

## Open hunt areas (unscored leads)

- (Entity-kind unification was scored 2026-10-07 - it became C4, #2.)
- Room-as-replica: client runs a local `Room` for *everything*, not just
  predicted movement - server snapshot becomes a reconciliation source
  for the full world. Subsumes C1 but 5 - 10× the migration surface.
  PARTIALLY LANDED (2026-10-08): `client/src/game/replicas.ts` now owns
  the single roster-reconcile lifecycle every kind shares (live set →
  dead-evict → ensure → apply → reap) and the worldModel declarations
  exist to generate `kind.make()` - what remains is the replicas
  themselves consuming the declaration instead of hand-built classes.

### C5 - Navigation: route owns the runner, point-seek is escape-only
- **Status**: LANDED (pilot) 2026-10-13 - `runner`+`ctx.route` legs ride
  the flood carrot every think (pure pursuit); steerer beelines routed
  hops at any range. capRun 0 caps/480s → grab@108s, cap@~176s.
- **What dies when extended**: stale/orbitGd/orbitFails/traverseDir/
  passes (~100+ lines of orbit compensation in botLines.plan) shrink to
  "no-route fallback" only; seek-point becomes an escape hatch, not a
  navigation model. Next: `running` transits, then soak-verified retire.
- **Cost**: offline bots have no flood (`ctx.route` undefined) - they
  keep the old machinery; port a light flow field or accept it.
- **Ref**: `_docs/2026-10-13_BOT_NAV_ORBITS.md`


---

### C8 - TransientArena: one owner for every self-expiring visual (2026-12-14, PILOT LANDED)
- **Status**: PILOT SHIPPED same-day - scorch/splat/explosion/implosion
  migrated. Spawn sites needed zero changes: whatever appears in a
  registered array is adopted, ticked, and structurally reaped.
- **Evidence base** (all one failure class - orphaned/frozen transients):
  StaleWatch convictions of 18/18 scorches + 16/16 explosions frozen
  mid-life across the 15:10 double-reseat; explosion frozen at age=0 born
  after the freeze; zombiePushes 3385/47s in ribbon telemetry;
  dropVolatileWorldFx missing scorches/splats for YEARS (the enumeration
  approach provably can't stay complete); projRoster heartbeat invented
  for frozen sky shells; five patch layers total guarding one inversion.
- **The inversion**: objects owned their lifecycle; nothing owned the
  objects. Lifecycle contract was social (documented rules in
  client/AGENTS.md), so every leak class was a contract violation the
  compiler couldn't see.
- **The flip** (`client/src/effects/arena.ts`): registered arrays are
  arena-owned. Death is structural - a wall-clock deadline reaps no
  matter what update() does. Per-object try/catch: one thrower can never
  freeze lane neighbors again (prime suspect in the freeze, previously
  invisible). scorchEarth() is THE purge - partial purges inexpressible.
  A 5s wall-clock reaper collects even if the whole fx stage wedges.
- **What died**: scorch/explosions/implosions fx lanes + their rotation
  rationale; spawn-site population-cap blocks x3 (caps are arena config);
  the manual purge enumeration in dropVolatileWorldFx AND its years-old
  scorch/splat blind spot; the probe question itself (lane starvation vs
  object poison vs stage death is now irrelevant - all three self-clean).
- **Honest costs**: demoLifecycle clearWorldFxLists keeps manual loops as
  a no-op-in-prod fallback because test rigs construct unregistered
  worlds; debris/playerDebris/gibs/swipes/aoegizmos still on lanes
  (tranche 2); ribbons and wire-shells untouched (different ownership
  shape, tranche 3); scorchEarth is global - per-world purge would matter
  only if a second live world ever exists.
- **Verdict metric**: zero StaleWatch convictions for the four systems
  across any server-restart repro; rings die at the reseat boundary
  visibly. If a conviction ever fires again, it convicts the fx stage
  wholesale (fxTicks+0) rather than the objects.

## Pilot history

- 2026-11-02 - C5 client-mirror pilot (ball kind): added client/src/game/kindMake.ts
  factory registry (registerMake/makeKind/hasMake) and routed netBallSpawn
  construction through makeKind('ball', m, ctx) instead of 
ew Ball(...).
  Ball constructor args unchanged (factory wraps them); Ball.initNetMode +
  push/applyNetSegment/demo recording remain at the spawn site. tsc green;
  ballClock/predictAt/rubberband/staleSeg/tickNet + netMalformed/netReplay
  all pass (38 tests). No wire change, no deletion, rollback = revert the
  factory call site. Remaining 5 kinds (deploy/flag/pickup/creature/player)
  still hand-build; next pilot extends the registry to one of them.

### C6 - One position authority per rendered thing (marker anchors + ground truth)
- **Status**: LANDED 2026-11-13 - anchors half landed with the
  `onScreen`-gated mem-marker fix in remotes.ts (all three indicator
  writers now anchor `body.position + renderLift`; contact coords only
  survive as the designed last-known feature while no body is on
  screen). Ground half landed as `packLodMin` in heightmap.ts: the
  height texture's free G/B/A channels carry a separable min-pool of R
  at each coarse ring's reach (10/40/80m vertSpacing), each level's
  vertex shader selects its channel via one-hot `heightSel`/`parentSel`,
  and `clipmapSurfaceHeight` mirrors per-level samplers CPU-side. The
  drawn surface is now a provable lower bound of the collider (bound
  pinned by lodMin.test.ts). Verified: buttes horizon shot reads
  natural - no skyline scalloping; 758 client tests + tsc clean.
- **Status (prior)**: RANKED 2026-11-13 - evidence is two same-class bugs in
  five days, fresh, not theoretical.
- **The class**: anything the screen shows has ONE owner that decides
  where it is. Twice now a second owner positioned it:
  - 2026-11-08 changelog: IFF marker flicker - headhuntBadges wrote
    `position+1.6`, remotes lane wrote `position+renderLift`, same id.
  - 2026-11-13: detached marker - intel `contact.x/y/z` overwrote the
    body anchor for stale contacts while the body was on-screen.
  - Sibling: remote under-terrain - sim `getHeight`/`hmChord` vs drawn
    clipmap `getRenderedHeight`, two "ground" truths; F1 patch lifted
    the *remote* case but pickups/corpses/balls/deployables still can
    bury, and wire-below-drawn dips remain honest-but-invisible.
- **The upheaval (two halves, one rule)**:
  - **Anchors**: `indicators` may only ever be fed positions the body
    replica itself produced (`remotePlayer.position + renderLift` or
    nothing). Intel contacts carry *detection state* (fresh/mem/stale
    styling), never coordinates. "Either the body owns the point or
    nobody draws it" - a detached marker becomes unexpressible.
  - **Ground**: min-filter the clipmap LOD height reduction so the
    drawn surface is a provable LOWER bound of the sim surface. "Under
    terrain" stops existing for every entity kind at once - no
    per-kind patch. Residual flips to "slightly above a coarsened dip",
    which is shootable-honest.
- **What dies**: the marker-detach class (2 occurrences/5 days); the
  F1 conditional lift's residual cases; every future "X renders inside
  terrain" report for any entity kind.
- **Costs**: anchors - intel markers can no longer hold a last-known
  spot for an off-screen fresh contact, but that's allowed: mem markers
  keep `contact` coords (no body to contradict). The rule
  is only that a coordinate source loses to a live body, always.
  Ground - distant terrain reads very slightly deflated; min-filter
  can exaggerate thin spikes downward (one low vertex drags a cell);
  a percentile filter (say p5) instead of hard min is the cheap
  fallback if that reads badly.
- **Pilot**: anchors first - it's ~30 lines: strip coordinate reads
  from the intel-contact path in remotes.ts so contact only gates
  styling/visibility; observable verdict = a stale-contact sweep while
  the body is on-screen can never move the marker off the body
  (headless repro: force contact.fresh=false with body on-screen).
  Ground second - pilot on the mid-ring cell reduction only;
  falsifier = distant skyline visibly scallops or bodies float >2m on
  typical map cells.
- **Rollback**: both halves are local-render only; wire untouched.

### C7 - Derive, don't arbitrate: the claim-free spawn frame
- **Status**: PILOT 2026-11-24 - `claimLedger.rewindFrame` derives
  origin (hermite pos + MUZZLE_LEAD) and ownerVel (lerped shadow vel)
  when the journal reaches fireAt; claim pos ignored on the derived
  path, claim vel bounded to VEL_FRAME_SLACK=45 else shadow wins.
  Fallback = gated claimOrigin for thin journals. Measurability:
  `shot.frameDerive`/`shot.frameThin`/`shot.frameVelBound` heartbeat
  counters. claimOrigin/ownerVelOf moved to claimLedger.ts.
  **dir = declared claim field** (REVIEW 2026-11-24): aim is unbounded
  between moveReport samples - a 180° flick inside the journal gap is
  honest play, so a derived dir would punish exactly the shots it must
  accept, and any angular bound loose enough for flicks catches nothing.
  The claim is the only carrier of fire-instant aim; derivation
  rejected, not deferred.
- **Prior**: PROPOSED 2026-11-23 - full audit in
  `_docs/2026-11-23_NET_TRUST_BOUNDARY_AUDIT.md`. Evidence: prod
  `body refuse`/`aoe-refuse` forensics - painted hits refused 16-41m out
  when the per-field `ownerVel` gate silently swapped claim velocity for
  a stale shadow (gate removed in `edea3619`, but the *pattern* - every
  spawn field carrying its own asymmetric gate - is what keeps blooming
  honest-play refusals).
- **The upheaval**: `shotFired` becomes a pure intent (`fireAt`,
  `weaponType`, `shotId`); the server rewinds the shooter's OWN shadow
  to fireAt and derives origin/dir/ownerVel - the same "inputs up, truth
  down" model movement already uses. Nothing left to forge or desync
  against.
- **What dies**: `claimOrigin`, per-field spawn gates, `spawnWarp`
  forensics, the 3m clamp path. **What stays**: clamped-claim path as
  the declared fallback for rewind-thin shooters (reconnect, tab-resume).
- **Falsifier**: rewind-thin shooters get worse spawn frames than
  clamped claims - pilot keeps the claim fields sent-but-ignored behind
  a history-thickness check.

## Open hunt areas (unscored leads) - addendum 2026-11-13
- Remote-presentation lane count keeps growing: interp / DR simStep /
  edge-replay MoveSim (C4 pilot) / floorToGround floors now all own a
  slice of "where is this remote". C5's remote-replica unification is
  the structural answer; watch whether edge-replay eats interp's role
  first - if it does, floorToGround and half of remoteInterp can die
  rather than be unified.

### P1 - Razor frame: object-count collapse + GPU diet (performance upheaval)
- **Status**: PILOT LANDED 2026-12-08 - vm static-part merge recursive per-pivot, bolt 46->17 meshes, animated parts pinned surviving, mark load:vmMergeDone verified in live boot. Generalization step open: remote-presentation accessory merge + GPU post-chain diet.
- **Acceptance bar (JP 2026-12-08)**: heavy combat ≤3ms CPU + ≤1.5ms GPU at
  1600x900 on the dev box (i7-13700KF/3070 Ti) = ~80% headroom; potato
  (4x weaker CPU, ~10x weaker GPU + 0.5x resScale ladder) then lands inside
  60fps arithmetic. Measured now: 6-9ms CPU heavy / 6.1ms GPU total.
- **Evidence** (`_docs/2026-12-08_PERF_PROFILE.md` + probe chain):
  frame scales linearly with draw count (4.2ms@154 draws -> 9.1ms@283);
  per-object machinery (program resolution + matrix + traversal) ~30% of
  busy CPU; GPU per-pass: RenderPass 4.6ms, bloom 1.0ms, post chain 0.8ms.
  AUDIT CORRECTION: the scene is already well-instanced (part pools,
  atlas bodies, merged structures, sparse particle uploads) - the loose
  20-40-mesh object families are (a) the viewmodel weapon, drawn every
  frame in its own pass, (b) remote-presentation accessories. No other
  structural skeleton: the rest is inherent combat scaling.
- **The end state**: every always-drawn multi-part object is merged per
  animation pivot (visuals pixel-identical - pivots move, parts don't);
  heavy-combat draws <100; GPU post-chain costs what its pixels justify.
- **Pilot (landed shape, one seam)**: viewmodel static-part merge -
  unnamed static meshes in each weapon group baked into per-material
  merged geometry after bake-adoption settles; named animated parts
  (bolt/drum/string/arms/discAmmo/chainBarrels) untouched. Falsifier:
  any visual difference in the weapon's rest/fire/switch poses, or bake
  adoption failing on merged weapons. Verification: draw-count delta +
  frame EMA delta in probe combat + screenshot compare.
- **What dies**: 10-25 constant draws/frame in the vm pass; per-part
  matrix compose + program lookup for static decoration.
- **What stays**: per-part fire animations, bake adoption pipeline,
  ghost materials - all exactly as-is.


## C6 - Wire-driven shells: render-in-the-past keyframe interpolation (2026-12-09, measured)

**Problem.** Bouncing-weapon replicas self-integrate forward between keyframes.
Frame-vs-tick stepping differences amplify at terrain contact (chaos): the
replica integrates a path that never bounces while the server shell ricochets.
The next keyframe reveals the divergence as an instant velocity flip mid-air -
measured 50-71deg single-frame direction changes on wire shells at age 0.3-0.6s
(smooth_probe rows3, uid8/uid10/uid16). renderOffset absorbs position but
nothing can hide a velocity flip. The one systemic visible jerk machine left;
JP's butter-smooth priority covers enemy shells too.

**Candidate.** Wire replicas stop extrapolating entirely: render slightly
behind the server stepping between BUFFERED keyframes (interpolation in the
past) instead of predicting forward. No extrapolation = no wrong guesses = no
corrections. The industry-standard projectile-replication answer.

**Evidence for.** Direct measurement (rows2/rows3 anatomy); flat-flight shells
own-side already perfect (0.0deg jerk) so the class is confined to wire
replicas; keyframe cadence already exists for bouncing shells.

**Evidence against / cost.** wireDriven path surgery: keyframe cadence must be
dense enough for smooth interpolation (bandwidth cost), render-behind adds
visual latency to enemy shells, sticks/plants need edge-case handling. A quiet
careful session, not a hot patch.

**Status.** Filed, not accepted. Decide after JP's feel report on whether
enemy-shell jerk is actually perceptible in real play.


### C6 addendum 2026-12-09: real-latency measurement (probe on prod headhunt-1)

First production-RTT numbers (source: hitvis_matrix_probe.ts with
MATRIX_SERVER=play.jprice.app): spliceAvg 4.5m vs 0.5m localhost, youthAvg
44ms - the replica free-runs a full transit-time young before the first
echo, so the adoption correction is 9x the localhost size. unpaid=0 holds
at real latency. Hypothesis for the quiet session: pre-age replicas by
estimated transit AND/OR back-date server births by ping/2 - but the birth
timing chain (input latency + queue + transit + echo adoption) interacts
with victim rewind math, so measure before touching. Along-track
absorption hides most of it visually today.
