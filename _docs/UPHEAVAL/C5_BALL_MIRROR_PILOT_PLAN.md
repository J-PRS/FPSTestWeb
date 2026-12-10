# C5 client-mirror pilot plan - ball kind (draft for JP decision)

Status: PROPOSAL ONLY - no code written. Written 2026-12-10 during the
solo window; awaiting go/no-go.

## Audit findings (current state)

- `shared/worldModel.ts` (965 lines): all seven kinds declared; wire
  spine landed 2026-10-08. Ball is the declaration pilot - its table
  entry is the most complete.
- `shared/ballSim.ts` (397 lines): the deterministic ball sim ALREADY
  exists in shared (server uses it authoritatively). This is what makes
  ball the right pilot kind: replay needs no sim port, only consumption.
- `client/src/game/netBalls.ts` (577 lines): the client mirror today -
  hand-builds `new Ball(...)` from spawn rows, hand-reconciles keyframes
  (ballSegment binary frames), hand-manages the clock. Uses
  `reconcileReplicas` for roster lifecycle only; presentation/simulation
  is per-kind hand-written.
- `client/src/game/replicas.ts` (51 lines): generic roster reconcile
  already shared across 5+ kind lanes - the generation precedent exists.

## End state for this pilot (quoting C5)

"Replicas consume the declaration - generated `kind.make()` + replayed
sim; everything presented from one codepath." For ball: the replica runs
`ballSim` locally between keyframes instead of hand-interpolating, is
born from the declared spawnFields via a generated factory, and its
hash/diff/compare surfaces derive from the kind table rather than the
hand-written stateDebug/stateHash blocks.

## Falsifier + detection

Falsifier: if ball presentation needs client-decided outcomes (e.g.
visual-only behaviors the sim can't express - cosmetic bounce variance,
trails that must not replay), the universal claim is falsified for this
kind and ball stays a declared exception. Detection: pilot diff review -
any presentation behavior in netBalls/Ball.ts that reads wire state
directly instead of sim state, and can't be re-expressed as a sim
output, fires it.

## What dies / what stays (pilot scope only)

Dies: the hand-written keyframe interpolation in netBalls.ts (the
segment-consuming mirror logic, ~150-250 lines by early estimate -
exact count is pilot step 1). The hand-written ball blocks in
stateDebug/stateHash if the pilot reaches them.
Stays: server authority (invariant), the wire itself (NO wire change in
this pilot - same ballSpawn/ballSegment/ballDie bytes), Ball.ts visual
presentation, reconcileReplicas roster lifecycle (already generic).

## Costs (honest)

- Determinism gate: ballSim is already shared and deterministic (server
  runs it) - gate passes by construction; VERIFY step must confirm no
  ambient time/RNG crept into the client consumption path.
- Desync surface: replayed sim vs keyframe edges - divergence shows as
  ball visual drift. The existing replica-hash machinery detects it;
  the soak must watch ball-specific hash rows.
- CPU: ballSim per-replica per-frame - ball population is small (<30),
  measured negligible on server; client cost same order.
- Effort estimate: 3-6 hours including verification soaks. Rollback:
  pilot lands behind a per-kind gate (`?ballmirror=1` or a const); the
  hand-written path stays wired until soak-proven. Deletion is a later
  commit, not the pilot.

## Pilot scope (smallest slice that proves the shape)

1. Generated factory: `kind.make()` for ball consuming declared
   spawnFields - replaces `new Ball(...)` hand-build at the spawn site
   ONLY. First commit, independently verifiable.
2. Sim replay: between keyframes, advance `ballSim` instead of
   hand-interpolation; keyframes re-anchor the replica sim (same
   absorption semantics as projectile replicas already use - that
   machinery is proven).
3. NOT in pilot: stateDebug/stateHash block generation, other kinds,
   wire changes, claim-layer anything.

## Verification plan (per skill phase 4)

1. tsc + vitest client, bun test server, check.sh
2. Ball-specific soak: observer probes in a room with active ball play
   (headhunt/ctf), replica-hash rows clean, visual confirmation balls
   bounce/roll identically (E2E_GPU screenshot diff vs master)
3. Falsifier test: deliberately review whether any ball visual behavior
   (trails, bounce squash, spin) reads wire directly - if found and
   inexpressible as sim output, record exception and re-scope.
4. Divergence measurement: the existing kfDev/wiregap instruments for
   projectiles have ball analogs; compare replay-vs-interp divergence
   distributions, replay must be <= interp.

## Open questions for JP

1. Go/no-go at all this window (risk while untestable)
2. Gate style: url-param vs const-flip
3. Is the absorb-on-keyframe machinery shareable from projectiles, or
   does ball get its own (projectile absorption is velocity-aware;
   balls have bounce discontinuities - leaning separate-but-similar)
