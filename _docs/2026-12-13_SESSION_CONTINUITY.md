# Session Continuity - the reconnect cure (C7 implementation plan)

2026-12-13. Upheaval candidate C7 (`_docs/UPHEAVAL/CANDIDATES.md`), expanded
to a file-level plan. Status: PLANNED, no implementation started. The cover
slice (mid-game session veil + fast first retry, commit a8090362) already
landed and is explicitly the bandage this plan retires.

## 1. Evidence - what a flap actually looks like today

JP dump, 2026-12-13 18:22, wt flap at t=322s into a headhunt match:

- `Terrain swapped to rimrock.bin` at 322s - same file the session was
  already playing on.
- Render-stall compile burst: 76ms then 31ms then 26ms frames, with
  `born{Mesh:x95 ...bones}` then `born{Mesh:x229 ...}` rig rebirths.
- The same bots logged `Player joined` three times inside 40ms
  (49.015 / 49.020 / 49.050) - the server replays the roster once per
  processed join, and the rejoin produced multiple join passes.
- `inputSync: re-emitting input at seq 5 (server consumed 0)` - the
  server's input ledger for this seat is EMPTY. Either the grace reclaim
  failed or the seat is genuinely fresh. This is the massive-rewind
  fingerprint: a fresh seat means spawn-reset, not resume-in-place.
- `victimhit-big d=Infinity` - live shells voided by the reset.
- PICKUP DESYNC warns every tick for minutes afterward, never converging.
- 14fps sustained for seconds post-rejoin; `jitter: 810ms` - the rejoin
  burst starving the replacement lane, which is itself the next flap's
  seed. The roughness is not cosmetic, it is a feedback loop.

## 2. How real games do it (reference)

- Photon Quantum: reconnecting clients fetch a snapshot and the session
  *resumes* - the snapshot is input to reconciliation, not a rebuild
  trigger. The seat is held server-side with a deadline.
- Source-engine lineage: reconnect state is "an update for every object"
  - entities keyed by id are patched in place. Joining, teleporting, and
  reconnecting share one upsert path; there is no separate rebuild path.
- Valorant/Overwatch player experience: a brief reconnecting cover while
  state converges underneath; the world does not visibly churn.

Shared invariant across all of them: **reconcile, never reconstruct**.
Nothing already correct is destroyed and rebuilt.

## 3. Diagnosis - two paths, and reconnect rides the wrong one

The client has two state-application paths:

1. **The tick path** (cheap, continuous): binary ticks upsert remote
   entities in place through interpolation buffers. Entities that never
   left are never re-created. This path already IS reconcile-in-place.
2. **The gameState path** (expensive, destructive): built for cold joins.
   `network/world.ts onGameState` drops volatile FX, voids echoes, reseats
   every remote, reseeds scoreboard tallies, applies room info (terrain
   swap evaluation chain -> compileAtSpawn), restores the local body by
   input-journal replay. `NetworkManager.onDisconnect` clears the wire
   roster entirely.

There is no branching logic anywhere that asks "is this the world I
already have?" - because there is no identity to compare. Every gameState
is processed as world-replacement. A 2-second transport flap and a
room-hop to a new match receive the same treatment.

The compounding server-side gap: the join pipeline has no incremental
variant. A rejoining seat re-runs the full admission path - roster edges
re-broadcast to the joiner (the 3x bursts) and, if reclaim fails, the
seat is rebuilt from scratch (consumed-0 input ledger).

## 4. End state design

**roomEpoch**: every Room construction mints a monotonically increasing
epoch (server-local counter or timestamp; bootId already disambiguates
server restarts). gameState carries `{ bootId, roomEpoch }`. The client
records the pair for its resident world.

On gameState arrival the client classifies:

- **CONTINUATION** - same bootId, same roomEpoch, same terrain key: the
  world is the one already standing. gameState degrades to a big
  reconcile pass: per-kind roster upsert/reap through the SAME
  replicas.ts lifecycle the tick path uses; local body corrected through
  the SAME correction path as any server echo. Skipped entirely: terrain
  swap evaluation, compileAtSpawn, wire roster clear, remote purge/
  reseat, death-overlay/HUD churn, veil escalation.
- **TRANSITION** - anything differs: today's rebuild path, unchanged,
  but entered as a detected, deliberate transition (log line names WHY:
  new epoch / new boot / new terrain key).

Cold join is not a third case: it is a reconcile pass over an empty
world, plus the first-terrain load. That convergence is the long-run
win - one path, not two.

Server side, the join pipeline gains a resume variant: sessionToken
reclaim that re-keys the existing seat (position, input ledger, score,
alive/dead truth) instead of rebuilding it. Roster replay to a resuming
client can shrink to a diff or stay full-but-cheap (the client dedupes
by epoch either way).

## 5. What dies when complete

- The rejoin burst as a class: no same-world terrain re-swap, no
  recompile storm, no remote reseat whiplash, no roster rebroadcast
  storms.
- The massive-rewind class: reclaim becomes provable, so the body
  corrects by meters instead of spawn-reset plus seconds of journal
  replay.
- The permanent post-flap desync classes (pickup lane is the convicted
  exhibit): a reconnect that never dropped the replicas has nothing to
  re-converge. Lane heal loops shrink to genuine edge loss only.
- The flap-loop amplifier: no rejoin burst -> no main-thread starvation
  -> the replacement lane survives its own birth.
- Long-run: the double path itself. This is the Room-as-replica open
  lead in the upheaval ledger with reconnect as its forcing function.

## 6. Pilot sequence

Each step independently shippable, each with an observable verdict.
R0 gates everything: no fixing what is not measured.

### R0 - measurement repro (hours, no behavior change)

Reproduce a flap against the dev server (kill the wt lane or restart
dev-watch mid-match) with both server and client logs captured.

Questions to answer:
1. Does the grace reclaim fire? Trace the join: sessionToken presented,
   `reconnectGraceMs` timer cancelled, seat re-keyed - or fresh mint?
   The consumed-0 input ledger in the dump says fresh. Find WHERE the
   reclaim chain breaks (token mismatch? room re-created on restart?
   handoff not carrying seats?).
2. When `Terrain swapped` fires on a same-file rejoin, WHICH key
   component differed - texPath, skyDir, heightScale, tileSize? Add a
   one-line log of old vs new key parts at the dedupe failure point.
   (Hypothesis: match restart re-randomizes sky/tex and the swap is
   legitimate for a genuinely new world; or the key includes boot-primed
   undefined-vs-valued differences.)
3. Does dev-watch's `/state` handoff actually carry seats/rooms across
   restarts, or only close frames?

Verdict: written answers appended to this doc. Falsifier lives here:
if the flap pain turns out to be dominated by server-full-restart
(no handoff state at all), the candidate re-scopes to handoff durability
and the continuity fast path loses its main case.

### R1 - roomEpoch + same-world fast path

**Status update (same-day, measurement spine SHIPPED):** the identity
half of R1 landed as pure telemetry, zero behavior change - per the
evidence-first doctrine, the classifier proves itself in live dumps
before any rebuild skipping is allowed to depend on it:

- `Room.ts`: `readonly epoch` minted per construction.
- `roomFactory.ts`: monotonic counter mints; `roomFor(..., epochHint)`
  reseeds the counter past restored epochs so post-restart mints can
  never collide with a carried identity.
- `GameServer.ts`: exportRestore/restoreFrom carry `epoch` per room
  through the dev-watch /state handoff.
- `MessageHandler.ts`/`roomInfo.ts`/`shared/protocol.ts`: gameState
  stamps `roomEpoch` alongside the existing bootId.
- `client/src/networking/wireIn.ts` `classifyGameState`: consecutive
  gameStates classify into the dump log as CONTINUATION same-process /
  CONTINUATION across-restart / TRANSITION (world reminted - rebuild
  correct) / ROOM-HOP / UNKNOWN (pre-epoch server).
- `tests/roomEpoch.test.ts`: pins the wire stamp, the handoff
  roundtrip, and post-restore mint monotonicity.

What this already answers in the next dump: whether the 322s event was
a same-process flap (CONTINUATION same-process) or a redeploy
(across-restart) - attribution without guessing. The behavior half
(fast-path skips below) is unstarted and gated on that evidence.


- `server_bun/src/Room.ts`: mint `readonly epoch` at construction
  (server-wide counter on GameServer, or ms timestamp - collisions are
  impossible within one process either way).
- `shared/protocol.ts`: gameState gains `roomEpoch?: number` (optional -
  the wire is versioned and shipped together, but optional keeps test
  fixtures terse). PROTOCOL_VERSION bump.
- `client/src/game/net/world.ts`: record `(bootId, roomEpoch, terrainKey)`
  on first gameState; on later gameStates classify CONTINUATION vs
  TRANSITION. TRANSITION logs the reason.
- CONTINUATION skips: the applyTerrain call chain (it would dedupe
  anyway, but skipping makes the intent structural), compileAtSpawn,
  purgeStaleRemotes reseating, scoreboard reseed (merge-only instead:
  it is the same tally space), dropVolatileWorldFx (shells that never
  left the truth are not stale). Everything else still applies:
  player rows upsert, pickup/flag/deploy rows feed their roster heals,
  localPlayerState corrects the body.
- The session veil (a8090362) stays as the cover for the convergence
  window - unchanged behavior, just rarely needed.

Observable verdict: a same-room flap in a live soak produces zero
`Terrain swapped`/`joinCompile` lines, no born{} burst in renderStalls,
remotePlayers mesh census flat across the flap, and the restore replay
bounded by the blackout duration.

Rollback: revert the classification gate; the rebuild path still exists
in full.

### R2 - seat reclaim proof

**Status update (same-day, HALF SHIPPED in 54d9da4f):** the isDead
incoherence root cause convicted and fixed - it was structural, not a
race. Remotes re-heal liveness continuously through tick-record echo;
the local seat is edge-only (playerKill/playerRespawn are one-shot
reliable edges), so any loss or cross-lane mis-order across a flap
diverged it permanently. The snapshot heal detected it on every probe
but healLocalFromSnapshot only patched health/position - never the
flag. The heal now converges local liveness: server-dead latches
dead+deadConfirmedByWire, server-alive revives mirroring the respawn
edge (resetLifeState + reseat to snapshot pos), freshness-gated 1.5s
so edges still reordering around the flap win the cycle. Pins in
stateDebugHeal.test.ts (8/8 + fuzz 5/5).
Open remainder: the victimhit-big d=Infinity voided-shell line - quite
possibly downstream of the same incoherence (a dead-client-side seat
stops being a valid interaction surface); confirm against the next
flap repro before scoping a separate fix.

Whatever R0 convicts. Suspects in order:
1. dev-watch restarts do not hand off seat state, so every dev restart
   is structurally a fresh join. Fix: extend the `/state` handoff to
   seats (positions, input ledger high-water marks, scores) - the
   machinery exists for close frames already.
2. Token mismatch on transport failover: the sessionToken is presented
   but the reclaim lookup misses (id re-keying race, grace timer already
   reaped). Fix: trace and patch the lookup.
3. Reclaim works but the INPUT LEDGER resets anyway because it is keyed
   per-connection instead of per-seat. Fix: re-key the ledger with the
   seat.

Observable verdict: post-flap `inputSync` shows consumed > 0; restore
replay count proportional to blackout inputs only (single digits);
player position continuity within meters, never spawn-reset.

### R3 - lane convergence closure

Continuity flips the bug sign: today's rebuild cures stale replicas by
scorched earth; under continuity the lane heal loops must actually
converge. The pickup lane is the convicted non-converger. Suspects are
already enumerated in stateDebug's pickup detail payload (mirror never
settles / rest-vs-rest divergence / nonug rows / heal-loop starvation).
This is a bug-level fix inside the existing architecture, but it GATES
R4: do not generalize continuity onto lanes that cannot heal.

Observable verdict: flap a match mid-scatter, wait 30s without any
manual resync - zero persistent PICKUP lane keys in the desync census.

### R4 - reconcile-in-place generalization

gameState player rows upsert through the tick path's own remotePlayer
upsert rather than the join-path rebuild; playerJoined re-broadcasts to
a resuming client become no-op upserts by construction. The rebuild path
shrinks to genuine world transitions. This slice overlaps the C5 client
mirror (Room-as-replica) - fold into whichever lands first rather than
building twice.

Observable verdict: `Player joined` log lines on a same-room flap: zero
for extant ids (they never left). Remote render census across a flap:
bit-identical.

## 7. Costs and risks (honest)

- **Bug-sign flip**: scorched-earth rebuild currently hides reconciliation
  bugs by destruction. Continuity exposes them. R3 exists because of
  this; if heal loops prove structurally unable to converge, continuity
  must not ship.
- **Epoch mismatch miss**: a server crash without handoff must mint a
  new bootId (already does) and clients must treat ANY identity
  difference as TRANSITION. A silent mismatch is the worst case -
  divergence with no detection. Mitigation: conservative classifier -
  any doubt, rebuild.
- **Veil subtlety**: same-world reconnects should mostly never veil.
  The 0.9s fade delay already covers this; genuine transitions keep the
  full veil. Risk of the inverse bug (veil never arms when it should)
  is low because TRANSITION still arms it through the same drop path.
- **Server CPU**: none. Wire cost: one integer per gameState.
- **Migration risk**: protocol is shipped client+server together; the
  version bump force-reloads stale clients by design.

## 8. Open questions

- Should match restart (same room, new match) mint a new epoch? Answer
  depends on what actually resets server-side; R0 measurement answers
  empirically. Initial position: yes - a reseeded world is a new world.
- Can the roster replay for a resuming client shrink to a diff? Only
  worth it if the replay cost is measurable after dedupe; punt until R1
  measurement.
- Does P2P/RTC host migration need epoch semantics too? Parked lane,
  out of scope for now - classify all p2p gameStates as TRANSITION
  (today's behavior) until the lane unparks.

## 9. Verification assets

- `_tools/e2e` soak harness already flaps lanes in soak scenarios; add a
  same-room flap assertion once R1 lands (zero swap/compile log lines).
- The Alt+Q desync census + renderStalls instrumentation is the primary
  measurement surface - it convicted the problem, it verifies the cure.
- `server_bun/tests/scenarios/` harness for the R2 reclaim cases
  (kill socket, rejoin within grace, assert ledger continuity).

## 10. R0 verdicts (2026-12-13, code-traced + instrumented)

Static trace verdicts - definitive without a live repro:

1. **Reclaim path (same-process flap): structurally complete.**
   SessionManager.reclaim does token auth BEFORE the connected test
   (zombie-socket evictable), clears the grace timer inside
   registry.reclaim, re-keys the connection, replays the journal from
   resumeSeq, re-arms respawn for dead seats, re-applies the spawn
   hold for live ones. No hole found by reading. Failure in the wild,
   if real, is either a cross-restart case (below) or a token/lookup
   fault only a live repro can convict.
2. **Restart handoff IS wired end-to-end.** dev-watch holds /state
   in-memory; the dying child POSTs exportRestore() on shutdown, the
   respawned child restoreFrom()s at boot. Carried: pos/vel/rotation/
   health/isDead, class+perk (incl. pending picks), session tokens,
   pickup roster, deployable roster. NOT carried: input-ledger
   watermark (the consumed-0 fingerprint - cosmetic, replay absorbs
   it), kills/deaths/scores, match clock. Bots re-mint fresh regardless
   of handoff, so a restarted world is inherently PARTIALLY continuous
   - remote bots rebuild no matter what continuity the human seat gets.
   Design consequence: roomEpoch continuity across a restart should
   classify CONTINUATION for terrain/compile/own-seat purposes but
   must not promise remote-body continuity.
3. **Terrain re-swap cause: instrumented, evidence pending.** tex/sky
   are static spec fields (no per-match re-roll exists server-side),
   and no menu/offline path re-keys terrainActive - so a key component
   genuinely differed in the dump. mapAssets.ts now warns the exact
   was/now component diff on any same-bin re-swap (commit d45005da);
   the next natural flap convicts it. Suspects ranked: (a) heightScale/
   tileSize undefined-vs-default drift between boot-prime and gameState
   rows, (b) sky/tex present in one frame and absent in the other,
   (c) a second applyTerrain source (mapUpdate/admin) re-keying
   mid-session.
4. **The consumed-0 input ledger is NOT proof reclaim failed.** After
   a restart-restore the seat's player object is re-minted, so the
   watermark resets even when restore works perfectly. The dump's
   evidence is consistent with a dev-restart reconnect that mostly
   worked - position/health restore included. The actual pain in that
   scenario is the rebuild burst, not lost seat state. (Whether the
   18:22 flap even WAS a restart is unproven - srvPing 208ms suggests
   the user may have been on a WAN server, where no restart applies
   and reclaim should have been total. The instrumented client + a
   repro will settle it.)

Live-repro remainder (not yet done): flap a spawned-stack client
mid-match and read both ends; verify reclaim fires with consumed>0 on
a pure transport flap; capture the terrain-key warn in the wild.

5. **LIVE REPRO (2026-12-13, `_tools/e2e/reconnect.ts`, E2E_GPU=1, 4/4
   checks green)**: a same-process hard drop + token reconnect reclaims
   the seat (same playerId, zero leaves, tick stream resumes). CRITICAL
   negative result: NO terrain re-swap and NO joinCompile fired on the
   rejoin - the terrainActive dedupe works when keys match, and the
   rejoin does not inherently rebuild the world. The 322s-dump heavy
   burst therefore does NOT reproduce in the same-process small-room
   case; its causes are narrowed to: (a) a cross-restart reconnect
   (dev-watch or VPS redeploy - handoff restores seats but the client
   has no idea nothing else changed), (b) WAN-flap conditions
   (srvPing 208ms in the dump hints the user may have been on the
   remote box, not localhost), or (c) large-roster rebroadcast cost
   (12-player match vs 4-bot repro). Residual roughness that DID
   reproduce in the small case: `isDead client=true server=false`
   StateHash desync immediately post-rejoin (alive/dead truth
   incoherent across the flap - the death/respawn churn fingerprint),
   and victimhit-big d=Infinity (shells voided). These two are the
   same-process flap's real remaining defects and they are
   reconcile-semantics bugs, not rebuild-cost bugs.
6. **Design consequence for R1**: the fast-path gate must key on
   identity continuity (bootId+roomEpoch), not on the terrain key
   alone - the repro shows terrain cost is already deduped when the
   process survives. The heavy burst the user feels lives in the
   TRANSITION-that-should-be-CONTINUATION case: restart-with-handoff
   restores the seat server-side but the client treats the gameState
   as a fresh cold join because nothing tells it otherwise. That is
   the exact gap roomEpoch+bootId closes: handoff must carry the room
   epoch so a restarted server re-issues the SAME epoch for a restored
   room, and the client classifies CONTINUATION even across the
   process boundary.
