# Transient Lifecycle Audit - 2026-12-14

Full census of every visual-transient ownership surface in the client,
graded against one question: **can this artifact outlive its welcome if
its tick dies, its owner dies, or the session reseats under it?**

The failure shape that motivated the audit (same day): scorch decals,
explosions, beams, and shells frozen mid-air permanently after a double
reseat - aging everywhere was tick-driven (`life -= dt`), reaping was
owner-cooperative, and the reapers themselves depended on the health of
the thing being reaped.

## The structural law

Every transient visual must satisfy one of:

1. **Arena-owned** - registered array; wall-clock deadline reaps no
   matter what; per-object exception containment; scorchEarth purge.
2. **Wall-clock-backstopped pool** - tick-aged normally, but a shared
   5s wall-clock heartbeat (`onWallClockSweep`) reaps anything overdue
   even if the frame loop never ticks again.
3. **Wire-state-convergent** - replicas whose teardown is a state diff
   (roster reconcile), not an event edge - lossless by construction.

Anything meeting none of the three is a convicted hole.

## Census

| Surface | Shape | Verdict | Mechanism |
|---|---|---|---|
| scorches/splats | world arrays | **CLOSED** | arena, deadline 8s/55s, caps 48/24 |
| explosions/implosions | world arrays | **CLOSED** | arena, 10s/8s, explosion 48-cap + 260m rule kept |
| debrisList/playerDebrisList | world arrays | **CLOSED** (this commit) | arena, 12s deadline, distance-tiered shard budget kept as registration tick |
| aoeGizmos | debug array | **CLOSED** (this commit) | arena, 10s |
| RibbonTrail slots | self-registered liveSet | **CLOSED** (this commit) | sweepStale now wall-clock driven at 2s (was game-tick call site - reaper died with the reaped); globalStall rebaseline capped at 5 consecutive sweeps - a wedged loop used to make frozen streaks immortal because the guard rebaselined forever |
| beams (EffectsManager) | pool array | **CLOSED** (this commit) | dieAtMs stamped at spawn, sweepOverdue on wall-clock heartbeat - the frozen-laser class |
| particles (EffectsManager) | pool buckets | **CLOSED** (this commit) | same dieAtMs backstop |
| projectile replicas (shells) | wire replicas | **CLOSED** (pre-existing) | projRoster two-heartbeat state-diff teardown - lossless by construction; dropVolatileWorldFx at rebase |
| deployables / fieldRings | wire replicas + terrain slots | **CONVERGENT** | snapshot reconcile drops what the server no longer lists; staleWatch fieldRing census guards the invariant ring-count <= deploy-count |
| quarks/trail particle systems (vfxRuntime) | self-managed pools | **PARTIAL** | starve-reaper exists with self-healing detach semantics but is tick-driven; frozen residue is small-artifact noise, not geometry. Tranche 3: stamp systems, sweep stale ones wall-clock |
| gibs (swarms.ts) | typed-array slot pools | **PARTIAL** | intrinsic per-slot life but tick-aged; a dead lane freezes instanced chunks mid-air. No memory leak (pool). Tranche 3 candidate - needs per-slot wall-clock stamps in the pool struct |
| cam swipes (swingTrails) | module list of ribbon records | **COVERED-BY-PROXY** | the visible artifact is a RibbonTrail slot, reaped wall-clock now; dead records linger in a module array invisibly (memory-only, bounded small) |
| hitViz flashes | small array | **LOW** | sub-second flashes; eviction path disposes correctly; worst case a frozen small flash |
| damage numbers | pooled sprites | **LOW** | sub-second; hudTick-driven |
| speedlines/ambient/birds | continuous, not transient | n/a | no expiry semantics to violate |
| spawn gizmos/structures | persistent world geometry | n/a | not transient |

## What "impossible by design" now means

A permanent visible artifact requires ALL of these independent failures
at once: the frame-loop fx stage dies, AND the object escapes arena
deadline death (arrays), AND the wall-clock heartbeat interval dies
(pools/ribbons), AND the reseat scorchEarth never runs, AND the wire
roster never converges (replicas). The first four are independent
mechanisms sharing no code path; the interval doesn't even share the
rAF scheduler. Single points of failure no longer produce permanence -
they produce a visible hiccup and a log line.

## Open residuals (honest)

- The wedge itself - whatever froze the fx stage post-reseat on
  2026-12-14 - is now harmless-to-visuals but still unknown. The
  fxLaneProbe/staleWatch instrumentation remains to convict it if it
  recurs; with trash self-cleaning, the symptom becomes "fx hiccup"
  instead of "permanent artifact archaeology".
- Quarks/gibs tranche 3: same wall-clock stamp treatment, needs
  per-system/per-slot semantics - small win, moderate care.
- zombiePushes owner-hygiene: the reaper now closes the visible hole
  regardless, but owners that outlive ribbons still waste slots -
  the tag census (`reapedByTag`) names them when it happens.

## Addendum - bootstrap independence (commit ecf9c5e0)

Field evidence (fxTicks+0, arena=unregistered) exposed that the arena's
own boot path still carried the inversion it was built to kill:
registration ran inside fxTick, adoption only inside arenaTick, and the
reaper armed at first registration - so in the exact wedge shape the
arena exists for, the whole apparatus including its backstop was inert.

Closed structurally:
- reaper arms at module import, not first use
- the wall-clock sweep adopts-before-reaping, so entries pushed into
  registered arrays die at a bounded time even with zero ticks ever
  (contract-tested: the wedge-zero shape)
- registration moved to the top of the loop body, before the veil
  early-return and the demoPaused gate

Death of arena-owned transients is now independent of the frame loop,
the veil state, the demo gate, and the order of boot. Remaining
dependence-by-design: objects must be IN a registered array (spawn =
push) and the arrays must keep stable identity (both verified: world
state is created once in main.ts and purged in place).

## The wedge inquest itself - status

Gate autopsy shipped in 3a7624f9: fxGate records demoPaused/demoMode/
inputFrozen/frame-count every frame; staleWatch convictions print it.
Discrimination table for the next wedged session:
- frames+0: the loop never passed the veil check - convicts veil re-arm
  at reseat, not the demo system
- frames+N demoPaused=true demoMode=paused: playback park wedge -
  convicts the DemoManager terminal-park design (mp4 render end state,
  natural playback end, or an involuntary playDemoData trigger)
- frames+N demoPaused=false: logically impossible with fxTicks+0 -
  would convict the probe wiring itself

## INQUEST CLOSED - root cause and regression gate

Root cause (commit 101dc754): the spacebar - the jump key - toggled demo
playback whenever a clip was merely loaded (isLoadedForPlayback stays
true after any clip ends). Jumping mid-match silently re-entered
playback of a stale clip; input froze, mode parked at terminal 'paused',
and the fx gate wedged with every transient frozen mid-life. Fixed by
gating space on the ACTIVE playback mode only.

Regression gate: _tools/devin_scratch/wedge-space-probe.cjs - headless
reproduction of the full chain, mutation-verified (fails on the reverted
one-liner with 'input froze on space in live play', passes fixed).

## Tranche 3 partial close - gibs

Gib pools grow-when-full with no eviction, so a wedged fx stage both froze
gibs mid-air AND never recycled their slots. Closed with the laziest correct
pattern: the wall-clock sweep substitute-ticks any pool whose own update
has gone silent past 4s, driving the EXISTING death logic unchanged (stub
terrain - physics fidelity is irrelevant in a wedge, only death matters).
In health the tick refreshes lastTickMs every frame and the sweep is a
no-op. No new arrays, no repack surgery, no per-slot stamps.

## Quarks - examined, deliberately deferred

three.quarks emitters age inside batcher.update(dt) in the fx tick. A
wall-clock substitute is NOT trivially correct here: emitter removal is
owner-driven and scattered across call sites, and force-advancing the
batcher off-frame interacts with burst emission scheduling. The wedge is
root-caused and fixed (spacebar), the arena covers every large-artifact
class, and quark puffs are small ephemeral noise even in a fresh wedge.
Revisit only if field evidence convicts them - the substitute-tick pattern
(gibs) is the template if so.

## Tranche 3 complete - quarks + weld beams closed (2026-12-14 evening, commit 737eb525)

The deferral below lasted hours, not days: the field dump convicted both
surfaces the same evening (frozen-halo screenshot; weldBeams vis at
lastMs=92s with the convicted bootHoldActive mechanism - disconnected +
inputFrozen gates tickEntities, freezing the whole entity layer through
any wt flap).

1. Quarks one-shots: the batcher prune is tick-driven (ps.time freezes
   with the pipeline), so any freeze parked particles mid-air forever -
   and the halo is NOT small-artifact noise, it is a screen-filling
   bloom-fed sprite. LiveSet wall-clock-stamps every live one-shot at
   birth (add stamps, delete unstamps, pool reuse re-stamps); the arena
   sweep hard-disposes anything past 2x duration + 3s - unreachable in
   health since emission ends at duration and particle life is capped
   inside it. Reaped systems are disposed, never pooled. Rides the
   playback gate. Contract-tested (vfxRuntime.test.ts, 11/11).
2. Weld beams: the 250ms expiry lived inside update() alone. Now
   per-beam try/catch (one throwing beam can't kill the cull for all)
   plus a wall-clock sweep reaping any beam 2s past its last relay
   regardless of frame-loop health.

Every visual-transient surface in the census is now structurally closed.
Residuals that are NOT zombie-class: the bootHold freeze itself (the
world pauses during network flaps - a UX question, not a trash one) and
the leakWatch static-pool census noise (leakGrowing stays false in the
field - pooled reserves are orphans by definition, the instrument's
growth verdict is the real signal).
