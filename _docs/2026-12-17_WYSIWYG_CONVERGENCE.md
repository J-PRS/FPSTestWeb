# Closing the client-server hit discrepancy (2026-12-17)

> CLOCK-ROOT POSTSCRIPT (2026-12-17 late, degraded-network measurement):
> under 150ms+60jitter+1% loss on WT (udpproxy faithful-loss harness,
> `_tools/e2e/udpproxy.ts` + `_scratch/wanwtprobe.ts` against preview
> :5500), the entire shooter-side noise surface traced to ONE root: the
> server-clock estimate. Clock probes rode the tick collect batch, which
> falls to the reliable stream whenever it outgrows one datagram - the
> stamps then queued head-of-line seconds deep while the echo RTT still
> measured fresh (one-way queueing is RTT-invisible), and the estimator
> measured queue depth into the clock: clk walked to -48s, spliceAvg was
> 21.6m, every downstream birth-reconstruction number was garbage.
> Fix (commit 86417a43): ping/pong/srvPing bypass the collect batch and
> ride standalone QUIC datagrams end-to-end; estimator rejects stale-RTT
> samples behind a persistent floor. Post-fix census on the same shaped
> link: clk holds +/-25ms, spliceAvg 6.2m then 3.1-4.6m with recent rows
> sub-meter, uplink-bias feedback live (asym n=94), zero prediction
> corrections, zero lane-collapse events, unpaid=0 with every stamped
> echo confirming. The lane collapse/reject-snap class (corr err=126m
> iseq=none journal=0) has not reproduced since the clock fix - it was
> downstream. Residual class convicted same evening (commit 6f4b59da,
> corpse/inflight/noshell forensics at preconfirm expiry): phantom/noPaint
> under degradation is fan-pellet + bounce-shell divergence - the replica
> lived and died without painting (corpse 6/9 in wanwt8), corpse ages
> 0.2-0.6s, fan weapons dominating (Sprinkler 6 of 9 cases). Spread and
> ricochet chaos amplifies sub-meter birth noise into meters of flight
> divergence - near the irreducible physics floor. Direct weapons are
> clean (single digits over minutes of combat across wanwt3-8). Caveat:
> fan pulls share one shotId, so the corpse class is sibling-aliased for
> fan weapons. Player-facing residue: some indirect hits feed back at
> wire latency instead of instantly - honest degradation, not a lie.
> Tooling provenance: `_scratch/clktrace.ts` for the estimator
> conviction, census logs `_scratch/wanwt3-8.log`.

> VERIFICATION POSTSCRIPT (2026-12-17 evening, live measurement): both
> lanes are now proven in real combat, not just scenario tests.
> Projectile lane: two 90-120s autopilot soaks in live headhunt-1 bot
> combat (`_scratch/wysiwygprobe.ts`, E2E_GPU=1, vite dev client) read
> `paintRefuseOwn` ABSENT (zero genuinely-painted shells refused) with
> hitvis GOOD and payStrict converting - `paintRescueLive` never even
> needed to fire because strict geometry paid every true paint.
> Beam lane: deterministic drive (`_scratch/beamdrive.ts` - direct
> yaw/pitch/trigger control, pinweap=8 after discovering pinweap indexes
> SLOT_DEFS not WeaponType: 12 was the PISTOL) produced
> `beam.ghostAnchor=55` in 40s - the anchor lane fires in live play.
> Degraded network: first CDP-emulated WAN probe (`_scratch/wanprobe.ts`,
> 150ms latency, ws lane, prod-bundle preview :5500 - vite dev boot
> starves under emulation, hundreds of serial module fetches) holds the
> doctrine: paintRefuseOwn zero, hitvis GOOD unpaid=0, blast rewind depth
> correctly deepening (backAvg 130ms vs 78ms LAN, lagAvg 81ms vs 43ms).
> Victim-side victimhit shows residual sx>2m counts dominated by
> fan-weapon sibling-corpse aliasing (one shotId per fan pull) and
> stuck-fuse taxonomy - instrument noise classes, not convicted
> geometric breaks. Server tick-spike attribution (hot= field in
> worstTicks + botMs.burst) convicted host-level stalls over bot logic:
> spikes cluster across unrelated sims in adjacent ticks and a 24ms
> 'burst' landed inside headhunt's trivial 12-player flagGoal scan.

> POSTSCRIPT (2026-12-17, same day, post-implementation): this report
> overstated novelty. Code-level verification after writing it found
> three of its five error classes already closed or closing in parallel
> work: class 2 (epoch estimation) was already demoted to fallback by
> paint-timestamped `pt` epochs in ghostLateTry/latePay; class 4 (report
> freshness) was fixed the same day by shot-exact flight-long reports
> (commits 24b0706cc/4c6ffbc3f) - literally this report's recommendation
> A, already landed; and the "100% painted conversion, non-negotiable"
> doctrine with a 6m unconditional rescue existed in latePay since
> 2026-12-09. What verification confirmed as genuinely open was one hole:
> the LIVE sweep (bodyTry) had no rescue at all - strict geometry or
> refusal, and nothing retests a live refusal, so a painted hit on any
> shell whose server arc diverged died exactly when the report won the
> arrival race (the long-flight w50 paintRefuse population). JP then
> sharpened the spec itself: victim cover protection is dropped - full
> shooter advantage, absolute WYSIWYG. Under that doctrine a shot-EXACT
> paint report inside the victim-wire reachability gate IS the hit:
> implemented as an unconditional rescue in bodyTry plus the same
> shot-exact unconditionality in latePay's 6m lane (unlabeled legacy
> reports keep every old bound - cross-shell noise is only impossible
> for shot-exact evidence). Census: shot.paintRescueLive(+OverSum/N) in
> the live lane, shot.paintRescue in the retro lane; the falsifier is
> paintRefuseOwn falling to zero in a clean foregrounded session.

Status: design report. Question asked: how do we close the remaining
client-server victim-position discrepancy while keeping the spec -
LAN feel, WYSIWYG shooting, favor the shooter: if it looks like a hit
on your screen, it is a hit. Builds on `2026-10-28_LAG_COMP_WYSIWYG.md`
(industry research + pipeline tour), `2026-12-08_GHOST_SEESAW_PHANTOM_HITS.md`
and `2026-12-09_PHANTOM_MACHINE_CONVICTED.md` (the birth-epoch lineage).
This document is about the victim-position half of the problem only;
shell birth-epoch aging is a separate, already-convicted axis.

## 1. The spec, formalized

One invariant covers all three slogans:

    paint <=> pay

- A hit the shooter's screen painted must be credited (WYSIWYG, favor
  the shooter, no paintRefuse).
- Damage the screen never painted must not be credited (no phantoms -
  the anti-half of the same coin: a hit you cannot see is indistinguishable
  from cheating or a bug, and both feel identical to the victim).
- Feedback must be immediate on the shooter client (LAN feel): hitmarker,
  damage numbers, healthbar prediction at sweep time, not after the
  server roundtrip.

The anti-cheat boundary that the spec does NOT cross: the server may
favor the shooter's evidence, but only within what the wire can support.
A painted position arbitrarily far from any replicated truth is a forged
claim, not a hit. Everything below lives inside that boundary.

## 2. Why this game sits in the hardest cell of the matrix

Industry lag compensation was designed for an easier problem:

- CS/Valorant/Overwatch are hitscan or near-hitscan. The validation
  instant is the trigger instant - one rewind, one test, no flight time.
  Victim speeds are 4-8 m/s, so a 20ms epoch error costs 10cm.
- Tribes 1/2 historically shipped no lag compensation at all - you led
  by your ping. That is honest but it is not the spec here.

Anabatic is projectiles (0.2-1s of shell flight) at ski speeds
(25-135 m/s measured in live dumps; a heavy at 40 m/s crosses its own
capsule diameter in one 50ms wire interval). Every error term in the
pipeline - epoch error, interpolation smoothing, extrapolation
divergence - multiplies by victim speed. A 50ms victim-position epoch
error that costs a hitscan game 30cm costs this game 1.5-6m, several
capsule diameters. This is why residual discrepancies that would be
invisible elsewhere are hit-deciding here, and why the victim-speed
distribution in the dumps (ghost census worst rows all 30-135 m/s AIR)
is not an edge case but the main case.

## 3. The pipeline as built today

### Client render (what the shooter sees)

`client/src/netcode/remoteSnapshots.ts` + `remoteInterp.ts` +
`entities/RemotePlayer.ts`:

- Snapshot interpolation with adaptive delay. Since the 2026-12-17 fix
  the buffer law is measured-coverage plus bounded uncertainty, settling
  around 60-70ms on a clean 20Hz stream (live-verified: lagAvg=62ms in
  real combat, down from 107-150ms manufactured by the old triple-counted
  law).
- Hermite velocity-aware blending between straddling snapshots, with
  overshoot guards.
- On starvation the victim free-runs (dead reckoning / simulating mode),
  capped, then converges back without snapping. While simulating, the
  rendered victim is extrapolated fiction: no wire epoch exists for it.
- `atCap` flags extrapolation-cap episodes - positions no rewind can
  ever validate.

### Client prediction (the paint)

`client/src/game/combat/impact.ts` (+ `blastForce.ts` for splash):

- The client flies its own predicted shell and sweeps it against the
  rendered victim positions. On contact: hitmarker, damage numbers,
  healthbar prediction immediately - the LAN feel - plus a ledger stamp
  (`expectDamageEcho`) so a later server verdict can be paired.
- The paint sweep reads `ghostPosition()` - the snapshot buffer sampled
  at the drawn frame's server epoch, compensated by the shooter's
  transit. The comment in `claimAdmitted` documents why: validating
  against raw rendered pos ghosts fast movers, validating against wire
  pos leads them.
- The client uplinks an aim ghost (`remotes.ts aimGhostFor`): the
  rendered feet position of the victim nearest the aim ray, or the fresh
  predicted-hit claim if one exists (<350ms), carrying `pt` - the paint
  moment stamped in server clock - and the shot nonce.

### Server validation (the pay)

`server_bun/src/projContact.ts`, `rewind.ts`, `beamSweep.ts`,
`combatBlast.ts`:

- Rewind ring: 1000ms of victim truth at ~25Hz (`pushRewindSample`).
- Rewind depth per victim: `back = shooterUplink + renderLagOfTarget
  - targetTransit` (`ghostBack`). The render lag is client-reported per
  victim and clamped by what the server measures on the path
  (`renderLagBoundOf` - the favor-the-cheater ceiling).
- Drawn-ghost anchoring (`ghostSpot`): if a fresh aim report exists
  (<300ms), the victim capsule is placed where the shooter's screen drew
  it, gated by reachability: the drawn spot must sit within slack
  (`6m + speed x (back+250ms)`) of the rewind window or live position.
  Epoch-corrected: the anchor rides forward by the rewind delta from
  paint-time to test-time, so victim motion since the paint stays honest.
- Strict capsule geometry since 2026-12-09; the slack lanes are compiled
  out, not deleted. Refused painted hits count `paintRefuse` (near-envelope
  only) and `paintRefuseOwn` (the painting shell itself).

This is already beyond industry standard practice - the drawn-ghost
report is exactly the Netick doctrine (validate against the interpolation
the renderer actually used) in uplink form. The remaining discrepancy is
not a missing architecture, it is the residual error of the reconstruction
inside it.

## 4. Evidence: where the invariant still breaks

From live Alt+Q dumps 2026-12-17 (localhost, clean network, real combat):

1. `paintRefuse=26` vs `payStrict=21` - painted hits refused strict
   geometry at a rate comparable to (here exceeding) payments. Even
   discounting report-persistence noise (unrelated shells retesting a
   stale report), this is the standing injustice metric.
2. `phantom=5`, `noPaint=4` (all w50 Longbow) - damage the screen never
   painted. Partly contaminated by a 135s tab-hidden window in that
   session (no rAF, no paints possible), but `phantom=3` in a clean
   earlier session is the honest baseline.
3. `ghostGd mean=0.3m, tail 1.6-4.8m` - the ghost-hit tail is halved by
   the interp fix but not zero; the tail victims are the fast airborne
   ones (census worst: 135 m/s).
4. `wiregap LEADING=1` - one hit credited 3.46m ahead of victim truth on
   a 36.3 m/s AIR victim with stale wire (170ms). Extrapolation overshoot
   beyond the 60ms-of-speed noise floor.
5. `rg` percentile in the ghost census: p50=0.14m but p95=1.77m,
   max 7.1m - the median shot is fine; the tail decides hits.

## 5. The mismatch taxonomy - five distinct error classes

These are separate mechanisms with separate fixes. Lumping them is how
past hunts chased one class with another class's fix.

### Class 1: Extrapolation fiction (dominant at speed)

When the shooter's buffer starves and the victim free-runs, the rendered
position is a client-side forecast. No rewind epoch contains it, because
it never happened in truth. If the victim landed, turned, or bounced
during the starvation, the divergence is unbounded by anything the server
can reconstruct - the drawn-ghost report is then the ONLY evidence, and
the reachability gate is the only thing deciding. Victims at ski speed
starve more often than slow ones (interest-tier suppression, arrival
jitter against a fast-movers-need-cadence world). Evidence: UNPRED flags
on the worst wiregap rows; `atCap` in echo stamps.

### Class 2: Epoch-estimation error (the scalar problem)

The server reconstructs WHEN the shooter saw the victim, not WHERE the
shooter saw them. The inputs are all estimates: per-victim renderLag
reported on a ~2s uplink cadence while the adaptive buffer swings inside
that window; uplink transit EMA vs per-shot birth lag; targetTransit on
the victim's own uplink; clock convergence. Each estimate is honest, but
they compose additively - at 30 m/s, a 30ms composite miss is 0.9m of
capsule displacement, half the strict envelope.

### Class 3: Interpolation smoothing transient

Even when interpolating cleanly, the rendered position is not the truth
at any epoch: Hermite easing, overshoot guards, converge steering after
gaps, ground-floor lifts. The server rewinds raw truth. The 2026-10-28
rework already matched the curve family (cubic Hermite both ends), but
the server reconstructs the curve from truth history while the client
draws it from wire arrival - same family, different inputs.

### Class 4: Report freshness vs shell flight time

The aim report lives 300-350ms. A full-draw longbow arrow flies 0.5-1s;
mortars longer. If the paint happens early in the server shell's transit
(or shell birth ages diverge), the report expires before the server shell
arrives at the victim, and validation falls back to reconstruction -
reimporting classes 1-3 for exactly the longest, most skillful shots.

### Class 5: Splash/AOE asymmetry

Blast sweeps validate against rewind reconstruction with per-victim lag;
the client paints splash prediction against rendered positions. Same
disease as direct hits plus radius-wide error tolerance, minus the
drawn-ghost direct-hit report path. Lower priority: radius slack absorbs
most of it.

## 6. The design space for closing it

Ordered by structural depth. These are not exclusive; the honest answer
is probably A now, B as the upheaval, C folded into B.

### Option A - make the report epoch-exact and flight-long (incremental)

The drawn-ghost report is the only channel that carries WHAT the shooter
saw rather than WHEN. Today it is thin: one crosshair-ray pick per uplink
window, 300ms fresh, victim-anchored.

- Persist the report per shot for the shell's whole flight plus transit
  margin (the shot nonce already exists in the report). The server keys
  validation for shell X to the report for shell X instead of a
  victim-anchored freshness race.
- Re-report while the shell is in flight (the shell's predicted position
  is client-side anyway; the incremental cost is a few bytes per uplink).
- Carry the paint-time rendered victim VELOCITY alongside position, so
  the server's epoch-correction uses the shooter's observed motion, not
  only the rewind delta (which embeds class-2 error).

Cost: small protocol addition, no architecture change. Kills class 4
outright, shrinks the consequences of 1-3 but not their cause. Falsifier:
`paintRefuseOwn` in clean sessions should drop toward zero within
measurement noise; if it does not, the residual is genuinely class 1-3
and option B stops being optional.

### Option B - shared deterministic victim render model (the upheaval)

The Netick doctrine taken literally: the server should not reconstruct
where the victim WAS and estimate when the shooter saw it - it should
reconstruct what the shooter SAW, byte for byte. This is possible because
the client's render is (or can be made) a deterministic function of:

1. the wire snapshot stream (server-authored, server-known),
2. the arrival timing of that stream (client-observed, reportable),
3. the render law (shared code, both ends).

The change: the victim interpolation/extrapolation law becomes a pure
deterministic function in `shared/` - same inputs, bit-identical output
on both ends. The client's uplink carries not a scalar lag but the minimal
render state: per victim, the snapshot epoch pair and blend factor, or
the extrapolation mode and its start epoch. That is a handful of bytes
per victim per uplink - the same traffic class as today's renderLag map.
The server then replays the render law over its own copy of the stream
with those inputs and validates against the result. The aim-ghost report
stays, but demoted: it becomes a checksum. Divergence beyond epsilon
between report and reconstruction is no longer a judgement call inside a
slack gate - it is a conviction of either cheating or a determinism bug,
both of which you want to see.

What this retires: class 2 entirely (no estimation - the state is
reported), class 3 entirely (same law, same inputs, same curve), class 1
reduced to the honest kernel: when the client extrapolates, the server
extrapolates identically, so the paint validates against the same fiction
the shooter aimed at. Whether validation SHOULD honor shared fiction is
a policy decision the architecture then exposes cleanly (see below).

The costs, honestly:

- Determinism discipline: interpolation must be float-deterministic
  across the same engine versions on both ends. The math involved is
  +,-,x and sqrt-free blending - tractable, but it is a permanent
  constraint on the render code, and it must be pinned by a replay test
  (server-feeds-stream, both-ends-render, compare bitwise or within
  1e-4).
- Arrival timing is client-reported input - a cheater can lie about
  their buffer state. But the lie buys nothing beyond what the wire
  supports: the reconstruction still validates inside the stream the
  server itself sent. The favor-the-cheater ceiling shifts from
  "estimated path measurement" to "positions the stream ever contained",
  which is strictly tighter.
- Interest-tier suppression and resend policy are server-side input
  decisions; they become part of the validated state, so cadence bugs
  surface as hit-validation divergences instead of invisible feel rot.
  That is a feature, but it means the census will get louder before it
  gets quieter.

### Option C - ballistic airborne convergence (targeted, folds into B)

The worst rows in every census are airborne victims. An airborne victim
in this game is close to ballistic - gravity plus drag, negligible
steering authority. Both ends already simulate ballistics for shells.
A shared airborne-victim extrapolation law (same integration, same drag
constants, seeded from the last wire velocity) makes class-1 error
near-zero for exactly the population that dominates the tail, without
waiting for B. Ground contact and landing are authority-only transitions,
so the law has a clean termination. Risk: the moments that matter most
(landing, ski re-engagement) are exactly where ballistics break - the
converge transient returns there. Smaller blast radius than B, but also
smaller retirement.

### Option D - victim-side rewind depth reduction (policy lever, not a fix)

Valorant's answer to the same pressure was to cap the rewind window
(200 -> 140ms): less rewind means less ghost means less discrepancy -
at the cost of honest high-ping players eating refused hits. Our
RENDER_LAG_BOUND is already tightened from the stale 200ms constants to
measured-evidence bounds. This lever trades one spec violation for
another and is mentioned only to be rejected as the primary answer:
it does not close paint<=>pay, it moves the boundary of who loses.

## 7. What keeping the spec actually requires

Worth stating because it constrains everything above:

- LAN feel is already secured and none of the options touch it: paint
  feedback is client-side at sweep time. No proposal here adds server
  roundtrips to feedback.
- Favor-the-shooter has a direction: when the evidence is ambiguous,
  pay. The slack gate is the current embodiment. Option B changes the
  embodiment, not the direction: reconstruction replaces estimation,
  and ties still pay.
- The victim's counter-spec (no dying behind cover) is what the rewind
  ceiling exists for. Every meter of ghost the shooter is granted is
  latency-of-death the victim feels. The spec as stated chooses the
  shooter; this report takes that as given, but the ceiling numbers
  (RENDER_LAG_BOUND_MAX 300ms, REWIND_MS 1000) are the dial where the
  victim's side of the bargain lives, and they should be tuned on
  measured victim-speed-era evidence, not inherited hitscan values.

## 8. Recommendation

1. Measure clean first. Every current verdict is contaminated by
   restart/handoff windows and tab-hidden freeze artifacts. Instrument
   the census to exclude hidden-window rows (the resync event already
   knows the window) before sizing anything. A clean foregrounded
   5-minute session with paintRefuseOwn, phantom, and ghost-tail split
   by victim speed is the decision input.
2. Ship option A regardless - it is small, additive, and its falsifier
   doubles as the measurement for whether B is necessary.
3. Evaluate B as an upheaval candidate against the pain surface: if
   clean-session paintRefuseOwn/payStrict stays above a few percent
   after A, the estimation architecture itself is the cost center and
   reconstruction is the retirement. The pilot for B is one victim, one
   weapon, one lane: replay-deterministic interp for remote players in
   the longbow direct-hit path only, behind a flag, with the checksum
   census running before any validation depends on it.
4. Reject D as a fix; keep the ceiling numbers as a separate tuning
   conversation informed by the victim-speed distribution measured here.

## Appendix: file map for the implementation paths

- Client render: `client/src/netcode/remoteSnapshots.ts` (buffer law),
  `remoteInterp.ts` (DR/converge), `entities/RemotePlayer.ts`
  (`ghostPosition`, `viewLagMs`, `atCap`).
- Client paint: `client/src/game/combat/impact.ts` (sweep, claim gate,
  echo stamp), `blastForce.ts` (splash), `game/ghostClaim.ts` +
  `game/remotes.ts aimGhostFor` (drawn-ghost uplink).
- Parity census: `client/src/game/parity.ts` (echo ledger, phantom
  classification, wiregap/LEADING, hitvis verdict).
- Server validation: `server_bun/src/projContact.ts` (`ghostBack`,
  `ghostSpot`, strict sweep, refuse census), `rewind.ts` (lag claims,
  bounds), `beamSweep.ts` (beams), `combatBlast.ts` (splash),
  `claimLedger.ts` (`rewindPos` Hermite).
- Evidence: this session's Alt+Q dumps in `logs/client.log` +
  `logs/OLD/client_2026_12_17*`; the interp-fix validation numbers in
  `changelog.txt` 2026-12-17.
