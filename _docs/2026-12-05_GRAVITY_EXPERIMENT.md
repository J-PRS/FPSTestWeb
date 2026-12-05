# Gravity experiment: the one-line knob (g28 -> g20 trial)

Status: LIVE IN DEV - `GRAVITY = -20` in `shared/movementCore.ts`, committed
(`b7d4c87a` swept + `0d29782e` lint extraction). Revert = restore `-28`,
everything below returns exactly the reference tuning.

## What was built

GRAVITY moved from `shared/movement.ts` to the leaf `movementCore.ts` as
the single tunable. The two mobility constants that must track it are no
longer constants at all - they DERIVE:

- `jumpSpeed` scales by sqrt(g/g0) - jump apex height `v^2/2g` is invariant
  (1.715m at any gravity).
- `jetForceUp` solves `u'(u'-g)/g = u0(u0-g0)/g0` (u = thrust accel =
  force/mass, medium mass 1.15 anchors) - held-jet MAX HEIGHT per tank is
  invariant (21.2m medium). At g20 this yields 25.7, NOT the naive
  ratio-scaled 25.

The naive ratio scaling trap, for the record: preserving thrust/weight
ratio preserves `u/g` but max height is `u(u-g)t^2/2g` - the coast phase
after flameout is gravity-priced too, so ratio scaling silently shrinks
climb height by exactly the gravity ratio (-29%). The solve costs one
line of algebra and exactly returns 35/9.8 at g28 (identity verified in
`server_bun/tests/movementGravity.test.ts`).

Per-class height parity at g20 (numbers from the same solve evaluated in
the test probe): medium exact, light -9%, heavy +26%. A single force
cannot be exact for all masses because the relation is nonlinear and
climb margins are thin; heavy climbing relatively better is inherent to
lower gravity (mass matters less when weight matters less).

## Reversibility proof

Full server suite green at BOTH gravities: 1757 pass / 0 fail at -20 and
at -28 (`bun test`, run twice back to back). This was the expensive part:
14 tests were pinned to g28 physics and had to be converted, not just
re-pinned:

- Ballistic caps/arcs now scale expectations by 28/g (ballCaps, ballSim
  bounce arithmetic, ordnanceAim drop comp, mortar range placement in
  roomprojectiles).
- Scenario geometry that assumed g28 arcs was re-staged robustly: sticky
  tests throw steep dives (stick in ~12 ticks at any gravity instead of
  lobs whose airtime scales with the knob); bombard probes the
  deterministic impact point on a first pass, then places the bystander
  relative to it (probe-and-place - robust to ANY gravity, and a pattern
  worth reusing for arc-dependent scenarios).
- stopTier's metrics witness was dropped (wire-presence assertions kept):
  the recordsStopped counter only increments when a non-forced heartbeat
  lands exactly on a sparse tick, and the heartbeat phase is itself
  gravity-sensitive because the suppression dead-reckoner extrapolates
  with GRAVITY. The wire-level contract (stopped seats ship only on
  staggered fulls) is the real teeth and passes unchanged.
- multiSpecies window doubled to 400 ticks - floatier hops stretch swarm
  close-in time; 200 was calibrated to g28 traverse.

## The bug the experiment exposed (the real payoff)

Wildlife could not bite AT ALL at g20: pounces fired (windup/pounce edge
counts unchanged) but zero bite events. Mechanism: the pounce's vertical
solve `vy = (dy + 0.5*g*t^2)/t` is gravity-adaptive, but the flight ends
at TOUCHDOWN, not at the commit time - and arrival steepness scales with
g. At g20 the shallow descent tail carried lunges meters past the target
before ground contact, outside the 4m bite radius. At g28 the near-
vertical slam masked it. Fix (`lungeBrake` in shared/creatureCore.ts): a
committed pounce that passes its target snapshot horizontally drops
instead of gliding - physics-correct at any gravity and arguably a latent
bug even at g28 for long shallow pounces. Evidence: hop-only room probe
at g20 pre-brake 125/125 hp untouched in 200+ ticks; post-brake the
pinned target dies. Pounces only - locomotion hop overshoot is how the
chase oscillation works and braking those stranded the swarm (verified:
broad brake -> multiSpecies 3/3 fail; pounce-only -> pass).

## The cost that cannot be tuned away

- Skiing downhill acceleration IS gravity (`g*sin(theta)`, no knob
  exists). At g20 the ski engine pumps 29% less speed out of every
  descent. Even with perfectly height-preserving jets, the jet/ski
  balance shifts toward jets - in a Tribes-like that is the core skill
  mechanic weakening.
- Every ballistic timescale stretches 1/sqrt(20/28) = +18%: floatier
  jumps, longer airtime, slower mortar drops. That is what lower gravity
  means; no recalibration removes it, it can only be chosen.
- Knockback/discjump/blast impulses: CLOSED same day (524c202d). The
  movement impulse() funnel scales dv.y by sqrt(g/g0) - identity at g28 -
  horizontal shove raw (no gravity price on sideways speed). Client
  knock/pull mirrors scale identically; the mirror bypasses the funnel,
  so unscaled it would have read every blast as a prediction divergence.
  Contract pinned in movementGravity.test. NOTE: the client mirror
  intentionally carries a dir.y term the server shove never applies -
  not a bug (decisions.md 2026-12-05): movement is client-authoritative,
  so the mirror formula IS the human discjump truth; the server flat-pop
  is the bot/echo approximation.

## Open questions for feel-testing

1. Does the ski weakening read as "floatier and worse" or does the longer
   airtime compensate by giving more ski conversion per launch?
2. Discjump loft now height-preserved - does the +18% hangtime on the same apex read as weaker, same, or better?
3. Mortar/GL lob timing - retuned muscle memory or acceptable?
4. Heavy mobility creep - the class identity question.

## Incidents / notes

- Multi-agent contention: the parallel hit-reg worker's commit `b7d4c87a`
  swept up the staged gravity files mid-flight (staged-but-uncommitted
  work rides along with whoever commits next). Nothing lost; the lint
  extraction landed separately as `0d29782e`. Lesson for parallel trees:
  commit early or don't stage until committing.
- Two sizeWatch re-pins landed with the work (CombatHandler 1479,
  RoomMoveSim 1046) - both foreign hit-reg growth, pinned per convention
  with extraction notes in the file.
- Pre-existing red NOT touched: `workerTransportDrain` client tests
  (2 failures, foreign transport work, gravity-independent).
