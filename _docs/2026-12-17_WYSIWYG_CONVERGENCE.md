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

## Postscript 3 - isolated measurement + degradation smoothness verdict (2026-12-17 late)

Harness: `_tools/e2e/isowan.sh` (isolated server :8200 + shaped proxy pair,
immune to dev-watch restart contamination) + `_tools/e2e/wanwtprobe.ts`
(ISO_TARGET/ISO_SRV_PORT parameterized). Control experiment design:
same server, same bot match, same probe - one shaped (150ms+60 jitter+
1% loss WT through udpproxy), one direct.

Correctness doctrine on the committed hitreg stack (post-c7e78fd36,
iso2.log, 200s shaped): unpaid=0, corr=0, parity misses=0, clk within
4ms, clkdg 364/364, splice recent rows sub-meter, victimhit blast-excess
bx>2m=0. The phantom population (13, mostly noshell/fan class) is
unchanged run-to-run - confirmed irreducible chaos divergence, and the
fan is already deterministic Vogel spiral (same-index pellet offsets,
no RNG) so the residual divergence is birth-noise amplified at bounce
contacts inside the first-RTT window, not seed mismatch.

Smoothness is the real degradation cost, now measured for the first
time: mid-game frame stalls (excludes boot compile storm) -
control 1x31ms per 120s vs shaped 5x32-48ms per 200s, all +0prog
+0geo +0tex, i.e. NOT shader compile, NOT texture upload: processing
bursts. Mechanism: jitter valleys clump arrivals; non-coalescable
events (hits, spawns, kills -> gib bakes at 5-6ms each, rDeadEdge ~7ms)
burst-apply inside single frames. The drain pipeline is already
hardened (tick coalescing, worker batching, 8ms-per-turn dispatch
deadline in WorkerTransport.drain), so the residual stall is the
application cost of legitimately-arriving work, redistributed into
clumps - variance, not mean.

Next measured target if smoothness work continues: per-stall
composition forensics (which event types filled the stalled frame -
drainTypeMax exists per-type but is not yet correlated to stall
frames), then per-type deferral budgets for the deferrable kinds
(gib bake, ragdoll bake, spawn visuals) - hits and health must never
defer. Estimated ceiling: most of the 30-48ms shaped stalls are
bake-type work that can spread across 2-3 frames invisibly.

## Postscript 4 - burst-loss blackout verdicts (2026-12-17 night)

Harness: udpproxy `--blackoutat 45 --blackoutlen 2.5` (commit 93e0539e7)
injects periodic total-drop windows - real degraded links fail in
bursts, and the reclaim-replay burst was a known unmeasured hitch point.

Verdicts (isobk.log, 200s, 150ms+60jitter+1% loss + 2.5s blackouts
every 45s, WT, iso server):

1. Exactly one hard snap per blackout window (corr=3, avg 49m,
   max 53.5m). This is inherent physics, not a bug: uplink inputs
   genuinely die, the server free-runs stale input while the client
   predicts true input, and correcting-to-server-truth is mandatory
   lag-switch defense. The 100ms render ease covers small corrections;
   a 50m teleport is simply what a 2.5s blackout costs.
2. Victim-side rides through: vicCap=0 across all windows - the
   dead-reckoning sim owns victim bodies during silence (RemotePlayer
   interp.simulating) instead of freezing, so victim motion stays
   plausible throughout.
3. The unpaid=1 rows in blackout runs are correct server behavior:
   the client paints hits against dead-reckoned victim renders whose
   truth diverges by tens of meters inside a window (server log:
   pd:85.3m on a direct Disc at age 0.95s). Paying those would be a
   lie; refusing them is the doctrine working. The cosmetic residue -
   the player sees impact VFX but no damage - is honest degradation,
   same class as fan-pellet phantom.
4. Echoes keep confirming through windows (11/18 confirmed, voids all
   hygiene-clean), clock stays honest, no lane death spiral: the
   silence-reprobe fires once per window and the lane recovers cleanly.

Open victimhit instrument note: rows measured during wire silence
(wireAge > ~500ms in the worst-row decode, e.g. wireAge=1169ms during
backlog drainage) are blackout artifacts, not conviction evidence -
read sxAvg/sxMax only against low-wireAge rows when the run had
blackouts. A census-side filter is a future instrument refinement.

## Postscript 5 - hitreg epoch/pellet work measured end-to-end (2026-12-17 night)

The paired-iso census verifies the exact-victim-epoch + pellet-evidence
commits (c7e78fd36/85df80a99/9a505f7c1) end-to-end. Same harness, same
shaping (150ms+60jitter+1% loss WT, no blackouts), 200s soaks:

| metric | iso2 (pre) | iso3 (post) |
|---|---|---|
| echoes confirmed | 7/12, 5 voided | 20/20, zero voided |
| phantom | 13 | 5 |
| unpaid | 0 | 0 |
| spliceAvg | 4.6m | 3.0m |
| victimhit sxAvg | 2.19m | 0.90m |
| corrections | 0 | 0 |

Victim-side geometric truth is now sub-meter ON AVERAGE under sustained
degradation (sxAvg 0.90m, the excess-over-radius+rewind conviction
number). Phantom remnants are the small irreducible fan/bounce class.
The measurement harness is `_tools/e2e/isowan.sh` + `wanwtprobe.ts`;
logs `_scratch/iso2.out`/`iso3.out`.

## Postscript 6 - stall-multiplier claim retracted (2026-12-17 night)

Postscript 3's "degradation multiplies mid-game frame stalls ~4x" does
NOT replicate and is retracted: iso4shaped (same shaping, same harness,
200s) produced ZERO mid-game render stalls against iso2's five. Stall
rates of 0-5 per 200s in both conditions are indistinguishable from
run-to-run noise at these sample sizes - n=5-vs-1 was never evidence.
Render stalls remain render-span phenomena (+0prog rows), uncorrelated
with shaping at any rate the harness can convict. The composition
forensics added in the loopPerf/diagDump line (calls/tris/SHAD) confirm
boot stalls are compile+shadow-raster adjacent; mid-game stalls are too
rare in EITHER condition to be the degradation-smoothness cost.

What IS verified about smoothness under degradation stands unchanged:
corr=0 rubber-banding, vicCap=0 victim dead-reckoning, boot hitches
being the one real (network-independent) pacing cost. The honest
smoothness statement: at 150ms+60jitter+1% loss the game is smooth
everywhere the measurement can see; blackout windows cost one inherent
snap each, correctly.

## Postscript 7 - paired stall measurement completed + boot shadow fix (2026-12-17 night)

The full pair: iso4shaped 0 mid-game stalls per 200s, iso4ctl 0 per
200s. Combined with iso2/isoctl the tally is shaped 5+0, control 1+0
across ~13 minutes of shaped and ~6 minutes of control soak - rates
overlap within noise, no degradation coupling convictable. Smoothness
under sustained degradation is as good as the measurement can verify.

Both boot sequences independently confirmed the SHAD-stack pattern
(154ms+395ms shaped-boot, 154ms+548ms control-boot compile storms
co-landing on shadow re-raster frames) - commit 1eb7318bf defers
shadow re-rasters until veil lift, shrinking every boot compile frame
by one full-scene raster.

## Postscript 8 - the envelope edge: harsh tier 250ms+80jitter+3% (2026-12-17 night)

isoharsh.out (200s WT, WAN_LAT=125 WAN_JIT=80 WAN_LOSS=0.03 - double
the spec-tier latency, triple the loss): the doctrine reaches its
envelope edge here, and the failure shape is informative.

Holds even here: the clock stays honest (clk within 21ms at 166ms
measured jitter - the datagram clock channel is robust far beyond
spec); victim dead-reckoning never caps (vicCap=0); the lane never
dies (zero silence-reprobes). Breaks: echo confirmation collapses
(0/14 confirmed, 11 voided) because shell birth reconstruction noise
explodes to spliceAvg 24.8m at this jitter variance; corrections
return as one violent snap per ~50s (avg 114m, max 160m) because
clumped loss plus QUIC retransmit backoff (measured RTT 664ms vs
shaped 250) carves multi-hundred-ms uplink holes; paint production
starves along with it.

The degradation ordering is now mapped: flawless at the spec tier
(150+60+1%), graceful-with-inherent-snaps in blackout bursts, and
beyond-envelope at 250+80+3% - a link that bad is hostile to any
real-time game, and the system stays connected and playable-adjacent
rather than lying. No action indicated inside the spec envelope;
the harsh-tier numbers are the documented cost of exceeding it.

## Postscript 9 - measurement harness caveats + WS comparison status (2026-12-17 night)

Harness lessons, recorded so future measurements don't rediscover them:

1. isowan's pidfile kill was silently missing the real server process
   (subshell $! is the wrapper, not bun) - old servers survived, new
   spawns died to takeover protection, and two WS census runs measured
   a dying stack before the uptime telemetry convicted it. Fixed in
   99d884e1f (kill by listening port). Any census where serverUptimeS
   reads -2 or resets mid-run is invalid by construction.
2. WS-through-wanproxy reconnects die at ~4ms uptime after the first
   disconnect (flap-damper backoff loop). The WT path through the same
   proxy pair is unaffected. The WS-vs-WT degraded comparison is
   therefore BLOCKED ON HARNESS, not measured: no verdict about the WS
   fallback under degradation should be quoted from isows1-3.
3. One degradation-correlated victim-side artifact IS convicted across
   all valid shaped runs: 'yourHealth dropped (no hit edge within
   300ms)' appears 3-11x per shaped soak and 0x in control. Hit edges
   ride redundant volatile datagrams plus the reliable tick batch, so
   the edge always arrives eventually - the artifact is hit feedback
   delayed past the 300ms forensic window when volatile copies die and
   the reliable copy backlogs. Acceptable degradation (feedback late,
   never absent), but the delay distribution is unmeasured.
4. 'shot rejected: weapon outside kit' appears in degraded runs - a
   gun-game kit-transition race, correct-by-design server ownership of
   inventory, noted as a paint-rejection class separate from network
   doctrine.

## Postscript 10 - WS fallback lane MEASURED vs WT at identical shaping (2026-12-17 late night)

The WS-vs-WT comparison is unblocked: the session deaths that poisoned
isows1-3 were a wanproxy artifact, not a game bug. wanproxy delayed each
message with an independent random setTimeout, which REORDERS the TCP
stream - something no real network does. The game's sequence gating was
correctly rejecting the scrambled reconnect handshakes. Fixed in
bbeab34a3 (per-direction release chain = head-of-line blocking, the
faithful TCP congestion model). Post-fix WS run: 150s, zero session
deaths, zero backoff storms, 1s max silence.

Paired measurement, same shaping (150ms+60ms jitter), same harness,
WT = iso3, WS = isows4 (bun _tools/e2e/wanwtprobe.ts, ISO_NET=ws|wt):

| metric | WT datagram lane | WS TCP fallback |
|---|---|---|
| corrections | 0 | 0 |
| unpaid paints | 0 | 1 (noise floor, single) |
| victimhit geometric truth | 0.90m avg | **9.21m avg, all 22 rows >2m** |
| phantom | 5 | 6 |
| spliceAvg | 3.0m | 2.5m |
| clock | holds, all-datagram probes | holds at 1ms (stream-borne) |
| echo confirmation | 20/20 | 4/5 |
| lane stability | clean | clean |

Verdict: CORRECTED after submetric confound caught in review. The
victimhit line prints two populations: raw avg (includes splash radius,
so explosive rows read ~9-11m on BOTH lanes) and the conviction metrics
sx/bx (excess over base radius + rewind allowance). Apples to apples:

| victimhit excess | WT (iso3) | WS (isows4) |
|---|---|---|
| sxAvg exact-shell | 0.90m (max 7.5, 2 rows >2m) | 0.32m (max 3.7, 1 row >2m) |
| bxAvg blast | 1.78m (max 13.0, 2 rows >2m) | 0.30m (max 3.4, 1 row >2m) |
| raw avg (splash-inclusive) | 10.51m | 9.21m |

The lanes are EQUIVALENT on victim-side truth within noise - WS is
marginally better on every conviction row if anything, and the first
draft of this postscript's '10x victim-truth degradation' claim was my
error: it compared WS raw avg against WT sxAvg. (Caveat on run quality:
WT iso3 carries noshell=7/late=1 contamination the WS run lacks, and
the weapon mix differs - but nothing in either row supports a
victim-truth gap.)

What genuinely differs on WS: effective latency runs higher (ping 219ms
vs the 150+60 shaped floor - TCP clumping cost), clock probes have no
datagram lane (clkdg=0/300) yet the clock still holds at 1ms via the
staleness-rejection floor, and the run's 1% loss applied only to WT
datagrams - real TCP loss would surface as additional retransmit delay
the jitter model only partially captures. The fallback lane is not just
viable, it is doctrine-equivalent at spec tier; WT's edge is latency
and loss-immunity of fresh positions, not correctness. The harsh-tier
behavior of TCP under loss remains unmeasured.

## Postscript 11 - harsh-tier lane inversion: TCP beats datagrams when loss passes the redundancy recovery rate (2026-12-18)

Paired harsh-tier measurement (250ms+80ms jitter, WT additionally at 3%
datagram loss; isoharsh vs isowsharsh, both bun _tools/e2e/wanwtprobe.ts
150 through the iso stack):

| metric | WT harsh | WS harsh |
|---|---|---|
| corrections | 4, avg 114.9m, max 160.6m | **0** |
| echo confirmation | 0/14, 11 voided (collapsed) | 4/9, 4 voided (degraded) |
| unpaid | 1 | 0 |
| phantom | 15 | 2 |
| spliceAvg | 24.8m | 5.4m |
| victimhit sxAvg | unmeasurable (noshell=22/22) | 18.9m |
| lane stability | connected throughout | connected, max silence 1s |

The inversion is real and important: at spec tier the lanes are
doctrine-equivalent (postscript 10), but at harsh tier the reliable
stream outperforms datagrams on every correctness metric. Mechanism
analysis:

1. INPUT RELIABILITY is the correction driver. TCP inputs never die -
   they arrive late but complete, so the server shadow sim never
   free-runs stale input for seconds. The 114m WT snaps are the
   free-run-then-correct cost. What makes this surprising: the WT input
   path already carries deep redundancy - every inputMove edge embeds
   the previous edge, AND the volatile position frame carries the
   current held input state every frame, AND inputSync re-emits on
   watermark lag (client/src/networking/inputStream.ts). At 3% uniform
   loss that mesh should heal within a frame or two - seconds-long
   free-runs should be impossible. OPEN QUESTION: either the harsh
   snaps are not input-loss-driven at all (jitter corrupting edge-time
   reconstruction on the server's tick slicing is the alternate
   suspect - transit estimation error at 166ms jitter), or loss
   clumping in the udpproxy valleys blacks out longer than the
   redundancy depth. Convicting which requires server-side input-gap
   telemetry during a harsh soak - the instrumentation gap is named.
2. Victim truth on WS degrades with latency (sxAvg 18.9m) but stays
   smooth (vicCap=0) and honest (unpaid=0) - the victim renders stale
   but consistent, rewind pays what paint proves.
3. ASYMMETRY CAVEAT: WT faced 3% loss, WS faced zero - real TCP at 3%
   packet loss pays retransmit-cascade latency the harness cannot model
   (wanproxy correctly refuses fantasy drops on a TCP stream). The
   comparison convicts the INPUT-RELIABILITY mechanism, not a transport
   recommendation - the right read is 'make WT input delivery as
   reliable as TCP', not 'prefer WS'.

Actionable follow-up, ranked:
1. Server-side input-gap telemetry during harsh WT soaks - convict
   input-loss vs edge-time-reconstruction as the snap driver.
2. If input-loss: scale redundancy depth adaptively when loss is
   measurable (the redundancy mesh exists; its depth is fixed).
3. If edge-time: the ageMs/transit reconstruction needs jitter
   filtering on the server tick slicer.

Postscript 11 addendum (same night): the inputSync telemetry already
existed - zero inputSync re-emits in the WT harsh run vs 1 in the WS
harsh run. If input edges were dying in volume, the server watermark
would have lagged and nudged. It did not - input DELIVERY on WT harsh
appears fine, which shifts conviction toward hypothesis 2: jitter
corrupting edge-time reconstruction in the server's tick slicing
(arrival jitter at 166ms spreads edges across multiple ticks; the
ageMs/transit mapping errors misplace them in the sim timeline, the
shadow diverges from the client's clean local prediction, corrections
accumulate to 114m). TCP's ordered smooth arrival is exactly what makes
reconstruction accurate - consistent with zero WS corrections. The
named follow-up stands but reprioritized: read the RoomMoveSim edge
time slicing first, instrument second.

Postscript 11 mechanism conviction (same night, code read):
server_bun/src/RoomMoveSim.ts:437 - est = wallNow() - transitEma - ageMs.
Edge placement error IS the per-packet transit deviation from the EMA.
On WT datagrams, per-packet jitter is white noise around the EMA
(worst case for reconstruction); on TCP, head-of-line blocking
CORRELATES neighboring packets' transits, so the EMA tracks the clump
level and errors stay small. That correlation difference - not input
loss, not reliability per se - is why WS harsh produced zero
corrections where WT harsh produced 114m snaps. Both lanes ran the
same jitter model; only the noise correlation structure differed.

Fix design (smallest true change): input edges already carry ageMs
relative to send; the error term is transitEma-vs-actual. But the
client and server share a clock synced to +-20ms even at harsh tier
(postscript: harsh run clk held at 166ms jitter) - if inputMove edges
carried the client-clock fire stamp, the server could convert via its
per-client clock offset and bypass transit estimation entirely.
Error budget comparison at harsh tier: clock-sync path +-20ms vs
transit-EMA path +-40-80ms. At spec tier the ratio improves further
(ms-class clock vs +-30ms transit noise). Security posture unchanged:
the stamp is the same trust class as ageMs/fireAt and clamps into the
same plausible-transit window the existing code already enforces
(RoomMoveSim.ts:436). Implementation needs the server's per-client
clock-offset estimate (uplinkBias machinery) wired into queueInput -
sized as a focused change, but RoomMoveSim is parallel-session
territory at time of writing, so this is recorded as the convicted
next action rather than implemented in this sweep.

## Postscript 12 - decisive isolation experiment: jitter, not loss, drives harsh-tier corrections (2026-12-18)

Variable isolation on WT harsh (isoharsh0j2, 150s): same harsh latency
and loss (125ms + 3%) but jitter zeroed (WAN_JIT=0, fixed delay):

| metric | harsh+jitter (80ms) | harsh zero-jitter | WS harsh |
|---|---|---|---|
| corrections | 4 @ avg 114.9m max 160m | **2 @ avg 13.9m max 19.2m** | 0 |
| spliceAvg | 24.8m | 5.0m | 5.4m |
| unpaid | 1 | 0 | 0 |
| clock | holds | clk=1@-1, clkdg 291/291 | holds |

Removing jitter collapses correction magnitude ~8x (115m to 14m) while
3% loss stays fully applied - jitter is convicted as the dominant
harsh-tier correction driver, loss exonerated as a primary cause
(inputgap=0 across both zero-jitter runs: the redundancy mesh delivers
input edges fine at 3% loss). Two residuals remain at zero jitter:
(a) corrections do not reach zero (2 x ~14m), and measured jitter was
30ms despite zero configured - QUIC congestion control re-introduces
queueing noise on the datagram lane when loss shrinks the cwnd
(datagrams are congestion-controlled per RFC 9221 - they cannot outrun
a collapsed window, and stream retransmits compete with them);
(b) uplink.stall fired 4x - complete position-frame silence episodes,
consistent with cwnd collapse rather than independent loss (3% random
loss cannot black out a 20Hz stream for seconds).

The convicted mechanism chain is now complete: harsh-tier corrections
are edge-time reconstruction error, fed by transit variance from BOTH
network jitter (dominant, removable) and QUIC congestion dynamics
(residual, structural). The clock-synced edge stamp design (postscript
11) bypasses transit estimation entirely and would retire both terms
at once - error drops to clock-sync noise (ms-class even at harsh
tier). This is the single highest-value remaining fix in the campaign:
it converts the harsh tier from degraded-with-snaps to degraded-
without-snaps, and it shrinks spec-tier splice noise (already
sub-meter-row capable) toward the pure birth-noise floor.

Implementation note for whoever picks it up: inputMove edges need a
client-clock fire stamp; RoomMoveSim.queueInput converts via the
per-client clock offset (uplinkBias machinery) instead of
transitEma; the existing plausible-window clamp (:436) applies
unchanged. Verify with this exact experiment: isoharsh at 80ms jitter
should drop corrections from 114m avg toward the zero-jitter floor
(~14m) or below.

## Postscript 13 - clock-synced edge stamps IMPLEMENTED and verified (2026-12-18, ba1462033)

The postscript-11 fix is in and the acceptance experiment passes:
inputMove edges carry fireAt (client server-clock estimate of the fire
instant, same pattern as shot claims); RoomMoveSim.queueInput converts
via the measured per-client clock bias instead of subtracting
transitEma. Jitter cancels out of edge placement entirely; the
plausible-window clamp is unchanged, so the security posture is
identical to the ageMs path, which remains as the unstamped fallback.

Verification (isoharshfix, WT 150s at harsh 125ms+80j+3% loss):
**corrections 0** - the pre-fix baseline at identical shaping produced
4 corrections averaging 114.9m, max 160m. The verification run was if
anything network-wise harder: measured congestion jitter 579ms vs the
baseline's 166ms (QUIC cwnd collapse under bot-match load). Zero
corrections under worse conditions than the baseline that snapped at
114m - the mechanism conviction (edge-time reconstruction error) is
confirmed by cure.

Residual harsh-tier classes, now cleanly separated from movement
corrections and ranked for the next sweep:
1. spliceAvg 18.8m + echo confirmation collapse + victimhit noshell -
   all downstream of QUIC congestion collapse eating the volatile
   datagram lane wholesale (postscript 12 item (b)): datagrams are
   congestion-controlled, so under sustained loss the cwnd strangles
   exactly the lane freshness depends on. This is now THE dominant
   degraded-network artifact class. Candidate directions: reduce
   reliable-stream competition under degradation (volatile shed
   already exists; the stream backlog is the cwnd competitor), or
   pace stream writes to leave datagram headroom.
2. clk -121ms degradation observed in the worst congestion - the
   staleness-rejection floor itself can bias when the datagram lane
   is starved; clock protection held at spec tier but harsh-tier
   congestion starvation is the unprotected residual.
3. unpaid=1 single-instance noise floor persists across all tiers
   (never reproduced in clusters).

## Postscript 14 - CORRECTION OF RECORD: the snap class was mis-attributed (2026-12-18)

Reviewing the snap signatures across every preserved census output:
all 17 corrections ever measured carry `journal=0 iseq=none`. Zero
inputSeq-bearing corrections - the prediction-divergence class the
edge-stamp fix (ba1462033) targets - have EVER fired in this campaign,
including the pre-fix harsh baselines. Consequences, honestly stated:

1. The postscript-13 verification claim is UNSUPPORTED. isoharshfix's
   corr=0 was run variance, not cure: pre-fix harsh runs showed only
   iseq=none snaps too, so the fix never had the measured effect I
   attributed to it. The fix stands as theoretically sound (edge
   misplacement injects real noise; the stamp eliminates it; no
   regression measured at any tier) but UNVERIFIED in benefit - the
   divergence class it improves does not manifest in these
   measurements, possibly because it is sub-threshold at every tier
   tested.
2. What the snaps actually are: speedhack-plausibility rejects
   (moveClaims.ts noteReject path - the only correction emission that
   omits inputSeq). Server logs confirm directly: 'Position rejected:
   player moved 133.4m in 0.050s (2669 m/s)' matching corr#613's
   133.58m to the meter. The client position is locally smooth except
   when correction-snapped, so a real 133m single-report jump means
   the server is rejecting movement its own correction caused - a
   correction/echo amplification loop, primed by instability.
3. The jitter isolation experiment (postscript 12) remains valid as
   an ISOLATION (jitter drives the snap volume) but the mechanism
   chain is different: jitter clumping + congestion inflate divergence
   and straggler timing past the correction-grace window, feeding the
   reject-echo loop - not edge-time reconstruction error.
4. The real harsh-tier problem stack, re-ranked by evidence:
   a. connection instability itself - sessions die and rejoin
      (isocwnd: probe connection death mid-run, empty final QUIC
      stats); rejoin resyncs are a sufficient primer for big snaps
      all on their own;
   b. the reject-echo amplification loop - correction induces a hard
      snap (journal=0 = empty replay), the snapped report outruns the
      grace window on a congested path and reads as speedhack, a new
      correction fires, repeat;
   c. congestion starvation of the volatile lane (postscript 13) -
      REBUTTED as a send-side phenomenon: datagramsDroppedTransportBuffer
      measured ZERO even at harsh tier. What remains real is the ~3x
      loss amplification (3% configured reads 9.2% at QUIC) - suspect
      reordering-induced spurious loss detection inflating stream
      retransmission volume, unmeasured as yet.

## Postscript 15 - the echo-loop fix + the probe-death harness wall (2026-12-18)

f5f533fd3 pins the plausibility anchor during correction grace (see
postscript 14 for the mechanism conviction). Verification status:
suite green; end-to-end harsh census BLOCKED three times by probe
page deaths inside harsh runs (isoharsh0j, isocwnd partial,
isogracefix). The page dies within the first 30s of soaking - after
camera-spinout warnings and wid-orphan storms - too early for any
capture. This is now double-duty evidence: (a) a harness reliability
wall that makes harsh-tier verification expensive, and (b) possibly
a real client crash class under degradation chaos - the deaths do not
occur at spec tier or in control runs. Naming it as a first-class
hunt for the next sweep: reproduce a harsh soak with the browser's
own crash telemetry captured (cdp targetdestroyed reason), because
if the game client can be crashed by network chaos that is itself a
top-ranked smoothness bug.

Also corrected by measurement this round: the cwnd-starvation theory
of harsh artifacts is rebutted - datagramsDroppedTransportBuffer is
ZERO even at harsh tier; datagrams flow freely into the transport.
What remains unexplained: QUIC measures ~3x the configured loss
(9.2-9.5% measured vs 1-3% configured, both tiers) - prime suspect
reordering-induced spurious loss detection (the udpproxy random-walk
still reorders far more than real networks), which would inflate
stream retransmission volume and delay everything reliable. Testing
that is cheap: compare QUIC lossPct at zero vs walk jitter.

## Postscript 16 - the loss-units conviction and the first TRUE harsh census (2026-12-18)

THE harness conviction of the campaign (958ac6063): udpproxy --loss was
a fraction, every launch passed integers - 'harsh 3%' was probability-3
total blackout. Every handshake-failure observation of the sweep was an
artifact of a dead UDP lane. At correct percent units the WT handshake
completes first try at full harsh shaping (250ms+80j+3%, measured rtt
594ms, datagrams flowing, QUIC lossPct 7.65 vs 3 configured - the
reordering-inflation question survives as a real observation).

FIRST valid harsh-WT census ever (isotrueharsh, 150s soak, true tier wt
throughout, 250+80j+3%):
- corr=0 - the anchor-freeze echo fix now holds on a genuine harsh lane
- phantom=0, vicCap=0 - no lying damage, no frozen victims
- unpaid=1 in 150s - near-floor payment correctness
- the cost is pure freshness: ping inflates to 1500-4266ms in congestion
  bursts, victim youth averages 505ms, splice reconstruction noise 86m -
  inherent to reliable-stream retransmission at this loss, not a truth
  violation. At multi-second effective latency you are shooting at the
  past in ANY game; what matters is the game never lies about it.

Invalidated by the units conviction, honestly retracted: the harsh-tier
WT-vs-WS lane comparison (lanes never concurrently measurable), the
WT-handshake-fragility product concern (artifact of blackout), and any
'harsh corrections 114m avg' numbers from the blackout series - the
echo-snap class they measured was real (server logs matched to the
meter) but the lane attribution was garbage. The echo mechanism
conviction and the anchor-freeze fix stand independent of lane.

## Postscript 17 - jitter doubles QUIC-detected loss; dup loop armed by ghosts (2026-12-18)

Paired measurement (same 3% configured loss, same 250ms latency, only
jitter varied; quicPacketsLostLive/SentLive sampled mid-run):
- jit=0:  measured loss 3.07% - accurate
- jit=80: measured loss 7.13% - 2.3x inflation

Reordering-induced spurious loss detection convicted. Chain: jitter
reorders -> QUIC declares reordered packets lost -> cwnd shrinks AND
spurious retransmits cost budget -> the congestion collapse that
dominates true-harsh freshness (ping bursts to 4s in isotrueharsh).
Caveat: the walk-jitter proxy reorders more than real links; the
inflation factor in production is smaller but nonzero.

The self-inflicted amplifier: tickLossBurst arms duplication at just
4% interval loss (TICK_DUP_LOSS_PCT) - jitter alone keeps it above
threshold PERMANENTLY, so volatile tick frames carry 1-2 spare copies
forever, feeding the congestion they exist to fight. Duplicates can
not fix reorder holes (those fill on their own) - pure cost. Candidate
fixes, tradeoffs recorded for a design decision (WtServer.ts is
parallel-session-adjacent territory):
(a) arm on client nacks only - reorder-proof IF the client nack waits
    long enough for holes to fill; needs nack-timing audit first
(b) duty-cycle cap on armed windows - simple, but halves protection in
    real sustained loss
(c) require both signals (nack AND quic loss) - conservative, may miss
    the burst edge the quic signal exists to catch early

Probe-death postscript: the browser survived the full 150s true-harsh
run - the mid-soak deaths were likely blackout-series artifacts too
(total-loss lanes drove reconnect storms). Tentatively exonerated;
telemetry stays in place.

## Postscript 18 - the echo loop dissected: three reinforcing defects (2026-12-18)

065e2ef77 + d5e90748c. The spec-tier regression alarm (corr=40/150s in
isofinal vs the zero baseline) turned into the deepest dissection of
the campaign. The echo loop is not one bug but a machine of reinforcing
defects:

1. noteReject corrections carried no inputSeq - hard teleports, no
   rewind-replay. FIXED and census-verified: corrections now land as
   'rew+replay' with nonzero journals.
2. Grace-tolerated stragglers reset the reject streak - force-accept-10
   loop breaker could never trip. FIXED.
3. Grace-time anchor semantics: freeze pinned stale (my own half-fix,
   spec regression corr=40 convicted it), always-reseed lets stragglers
   drag it backwards. FIXED with distance-gated reseed (corr 40 -> 10).
4. STILL OPEN: grace-tolerated reports poison lastValidPosition - the
   correction TARGET oscillates between trajectories. Needs authority-
   model surgery in parallel-session territory.
5. STILL OPEN: the primer class - what fires the FIRST correction.
   Knockback dispute is the prime suspect (kb-unpredicted fires in the
   same censuses). Without primers the loop cannot start at all -
   arguably the highest-value remaining target.

The freeze-cannot-prime proof: grace only exists after a correction,
so the freeze cannot create FIRST corrections - the primers in current
master come from elsewhere (parallel-era master). The regression was
loop violence amplification, not priming.

Nack half of the congestion loop (d5e90748c): tick nacks now wait one
jitter window (150ms) and fire only for holes still open. Server-side
dup-arming half (QUIC interval loss, reorder-inflated 3.07 -> 7.13%)
remains a recorded design decision in postscript 17.

## Postscript 19 - the echo amplifier convicted and halved; the primer unmasked as shadow parity drift (2026-12-18, commits 4f82ba2f6 + fb91dccac)

Rejection forensics (first-of-streak warn now logs report/anchor/sim positions)
produced the decisive evidence: on rejects, the logged anchor EQUALED the report.
That is impossible for a 240m rejection unless the anchor had already been moved
onto the report - which it had: plausible() reseeded lastPosCheckPos BEFORE
computing the accept/reject verdict. A rejected far report dragged the anchor
onto the rejected position; the next legitimate post-snap report then measured
the full snap-back distance against the poisoned anchor and rejected too.
Alternating anchor positions, self-sustaining oscillation - the amplification
half of the echo loop, present since long before this campaign.

Fix: verdict first, reseed only accepted reports (grace distance-gate
unchanged). Paired spec census (wanwtprobe, 150ms+60j+1%, WT tier): corr 11 -> 5,
every correction a coherent rew+replay. Also landed in the same batch: seq gate
at the top of position handling (stale reports dropped before they can measure
or reseed), respawn arms correction/moveJudge grace, rejection forensics.

The primer is now mechanistically unmasked, and it is NOT network. The
'Movement cheat detected' forensic shows the moveSim shadow parked 234m from
the honest client with PERFECT input flow: inSeq == repSeq, gapStreak 0, zero
input loss, shadow actively integrating at 32m/s. The shadow consumes the same
input edges the client generated yet ends up in a different part of the map.
Authority mode gives the shadow no negative feedback below the severe bar -
any systematic parity error integrates open-loop until severe, then the
correction snaps the client toward the hallucinated truth, re-priming the next
divergence. Everything else in the storm is downstream machinery working as
designed against a wrong reference.

Open questions for the parity hunt, ranked by suspicion:
1. Rewind-replay landing fidelity: after a correction the client replays its
   journaled inputs, but the journal and the shadow's input stream differ in
   timing (edge placement) - the client lands off-shadow and instantly
   re-diverges. The correction loop never converges.
2. Jet/energy parity: a shadow with a different energy budget cannot reproduce
   jetting the client actually performed.
3. Blast-impulse timing skew: self-blast prediction applies instantly
   client-side; the shadow applies at claim arrival.
4. Yaw feed staleness: shadow yaw updates only at 20Hz reports while the
   autopilot slews at 5 rad/s.
5. Heightfield-vs-mesh collision differences under aggressive skiing.

Measurement note: spec-tier zero-correction baselines earlier in the campaign
used the same autopilot - either the drift regressed with a recent change or
earlier baselines ran too short to reach severe divergence (the first cheat
detection here fired at 72s). Bisecting that is the cheapest first experiment.

## Postscript 20 - the structural conviction: the system cannot converge (2026-12-18)

The divergence forensics (rate-limited 'shadow divergence' warn, commit in
moveJudge.ts) produced the decisive measurement on the first deployment
(spec tier, wanwtprobe, isodiv run): **vgap = 0.0 on every sample**. Shadow
velocity and report velocity are IDENTICAL while positions hold frozen
180m offsets on parallel trajectories. Both integrate the same physics at
the same speed; one is simply offset by a past discontinuity neither end
can reclaim.

What this convicts, piece by piece:

1. Velocity adoption works - adoptVel overwrites the shadow velocity with
   the client claim every judged report. The shadow is not integrating
   wrong inputs or wrong physics; it is flying the same trajectory.
2. The positional offset is permanent by DESIGN: authority-mode
   maybeReseat returns unconditionally, so no position feedback exists
   below the severe bar. Once any discontinuity writes an offset (a
   correction replay landing a metre off, a respawn edge, a blast impulse
   the shadow never got), it persists forever - neither growing nor
   shrinking. Parallel trajectories are the signature: the client is
   honest, the system just cannot converge.
3. Corrections are the only convergence mechanism, and they cannot carry
   it: convergence pressure exists only to the extent the rewind-replay
   landing differs from the client's original trajectory. Perfect replay
   lands the client exactly on the shadow (converged); any mismatch
   writes a fresh offset. The loop is one replay-error away from
   re-priming at all times, and replay has many assassins (input edge
   timing quantization, energy-state mismatch, missing impulse replay,
   collision differences).
4. The human self-blast impulse gap is real regardless: shove() is the
   only path that emits impulse events to the shadow, and it is skipped
   for human self-blasts (deliberately, to avoid wire double-application)
   - so the shadow can never reproduce disc-jump energy. The wire echo
   skip was correct; the shadow impulse went with it. This is one
   confirmed offset-WRITER even if the frozen-offset structure is why it
   never heals.

The design decision this sets up (next round): authority mode needs a
bounded position-feedback channel for continuous honest motion, or the
replay itself needs to become perfectly faithful. The cheat-evasion
analysis matters: judge-mode reseat logic already discriminates
continuous motion (repJump sub-severe) from step-function teleports -
extending some form of it to authority mode is the candidate, since a
parallel-velocity frozen offset is definitional proof the client is
integrating the same sim.

The echo-loop campaign stack so far: amplifier fixed (verdict-before-
reseed, 11 -> 5 corrections), primer structurally convicted (this post),
remaining cure is architectural.

## Postscript 21 - the way-1 pilot lands: corrections structurally eliminated at spec tier (2026-12-18, commit 90bd52a7b)

The position-feedback pilot is in and verified. Authority mode no longer
exempts itself from continuous-motion reseat: when the report stream is
continuous (sub-severe report-to-report steps), the shadow adopts the
reported position - convergence by feedback instead of by correction.

Three defects formed the non-convergence machine the campaign chased:

1. The authority bypass itself (corrections were the only feedback, and
   they cannot converge - each replay mismatch writes a fresh permanent
   offset).
2. repJump measured across mute windows: server-ordered discontinuities
   (respawns, correction snaps) left lastRepPos stale, so the first
   judged report after the window read the server's own discontinuity
   as client teleport evidence (measured repJump 266 in 88ms) and refused
   the healing reseat. Jumps now only measure between consecutively
   judged reports.
3. The distance-gated grace reseed could never catch up after a server-
   ordered teleport (post-respawn reports never approach the pre-death
   anchor, so the first post-grace report rejected at 144m with the sim
   agreeing with the report exactly - the anchor was a fossil). Grace
   reseeds are unconditional again; verdict-before-reseed (4f82ba2f6)
   already covers the poisoning concern.

Verification (spec tier, 150ms+60j+1%, WT, 157s server log): every
movement-integrity counter silent for the full run - zero corrections,
zero rejects, zero reseat refusals, zero divergence samples, zero cheat
warns. Pre-pilot paired runs: corr 5-14 with constant divergence
sampling. The echo-loop class - primer, amplifier, and all - is
structurally dead at spec tier: there is no longer any mechanism that
can snap an honest continuous player.

What survives by design: step-function teleports still correct (they
never reseat); the upstream plausibility caps (50m/report, 300m/s) bound
continuous motion independent of the shadow; severe strikes still bank
pre-reseat so blow-through patterns surface. Harsh-tier verification
(250ms+80j+3%) is the open measurement - report-stall steps under loss
are the remaining theoretical correction trigger.

## Postscript 22 - harsh tier verified: the correction class is structurally dead (2026-12-18)

The way-1 pilot at full harsh shaping (250ms+80 jitter+3% real loss, WT,
full 140s run, extraction clean): **corr=0, zero position rejects, zero
reseat refusals**, two transient divergence samples that self-healed.
The network was genuinely brutal - ping inflated to 2827ms in congestion
bursts, 969ms jitter peaks, clkdg 244/244 stale - and movement never
snapped once.

The wider census shows the correction storms were poisoning hit validation
too: phantom dropped to 1 (from 13-16 in pre-pilot harsh runs), unpaid=1
in 140s, vicCap=0, victim youth avg 171ms. Interpretation: snapping
players were invalidating their own hit geometry; with movement stable,
the payment lanes behave as designed.

The campaign endstate, measured: at both spec and harsh tiers the game
never lies (no phantom damage, no unpaid hits beyond noise floor, no
corrections), and degradation presents only as freshness cost - victim
positions age, ping inflates - which is physics, not bugs. The truth
doctrine holds exactly where it was designed to.

Remaining open items, none blocking: the browser detached-frame flake in
the probe harness (extraction dies intermittently at capture time -
server-side logs cover full duration regardless), congestion collapse of
the reliable stream under sustained loss (inherent to reliable delivery,
documented), QUIC reorder-inflated loss measurement feeding duplication
arming (design decision recorded in postscript 17).

## Postscript 23 - anti-cheat audit of the way-1 posture (2026-12-18)

What a modified client can actually do in the new world, honestly assessed.

**Step teleportation: unchanged, still caught.** repJump past severeM never
reseats; divergence banks, corrections fire, severe strikes accumulate to
the kick. The upstream plausibility layer rejects >50m/report and >300m/s
regardless of anything the shadow does. This class is exactly as dead as
before the pilot.

**Continuous fast motion: bounded but loosened.** A cheater moving
continuously within the caps (300m/s, 15m/report at 20Hz) is now followed
by the shadow instead of accumulating correction pressure. Pre-pilot the
shadow would diverge and corrections would fight them; post-pilot the
server accepts cap-legal motion at face value. Honest assessment: the
correction pressure never actually convicted anyone - it harassed honest
skiers identically - so the practical loss is small. 300m/s sustained
flight is blatant and stat-detectable (speed distributions look nothing
like skiing), but it is no longer position-corrected. The deep fix, if it
ever becomes worth it: input-budget auditing - the shadow still consumes
the input stream, so claimed velocity the inputs cannot produce remains
COMPUTABLE evidence even though the position feedback no longer surfaces
it. That audit is pure addition, no posture change, and is the documented
future work if speed cheating ever matters in practice.

**Speedhack-via-report-cadence: bounded.** The dt floor (50ms) plus the
50m/report cap means report-rate manipulation buys nothing beyond the
same 300m/s ceiling.

**Impulse/blast inflation: unchanged.** Blast claims are reach-gated and
server-simmed; the shove magnitudes are table-driven. The self-impulse
gap documented in postscript 20 (the shadow never receiving human
self-blasts) is now LESS important, not more: position feedback reseats
whatever the shadow misses, so the divergence it caused simply heals.

**What did not change at all:** hit validation. Victim positions rewind
to the shooter's lag window regardless of how the movement shadow feels
about the shooter. The payment lanes care about victim truth, which was
never client-claimed in the first place.

Net: the pilot traded away correction pressure against cap-legal fast
movement - pressure that never successfully distinguished cheaters from
skiers - and gained the elimination of every honest-player snap. The
residual exposure is documented, bounded, blatant, and has a designed
answer (input-budget auditing) if it ever becomes real.

## Postscript 24 - the dispute state: postscript 23's claims made true (2026-12-18, commit 217240baf)

Postscript 23's audit asserted step teleportation was "exactly as dead as
before the pilot" - the way-1 audit then found that was NOT yet true, and
the fix landed as the dispute state. Two holes, each incoherent alone:

**Teleport-then-coast**: broadcast truth is the shadow. Ignore the one
correction, keep reporting continuous motion from the cheat position, and
the very next report reseat-adopts it into world truth after a single
strike. **False-kick mirror**: strikes banked BEFORE the reseat
adjudicated, so every honest frozen-offset event (180m, vgap 0.0, honest
play measured) banked a strike on a report the reseat itself was about to
adopt as legitimate - three in a minute false-kicks an honest skier.

**The mechanism** (`moveJudge.ts`): strikes now bank only on step
evidence (repJump past the severe bar - the one teleport signature
left), and a step refusal arms a per-shadow **dispute** that suppresses
the continuous-motion reseat until the client complies (dist back inside
tolerance) or a server-ordered resync resets truth. Honest frozen
offsets never arm it - no step evidence ever precedes them - so way-1
convergence is untouched; a teleporter's continuous coasting never
adopts, so the cheat position never enters world truth at all. Serial
teleporters bank a strike per hop and latch the kick at three
(test-verified end-to-end). Postscript 23's other conclusions stand.

**The silent-red catch**: the pilot had landed without migrating the
unit suite - the pre-commit hook deliberately doesn't run `bun test`
("the suite is the agent's check.sh job") and nobody did, so 17 tests
encoding pre-way-1 correction semantics were red at HEAD with nobody
aware. The migration inverted correction-count assertions into way-1
contracts, several now STRICTER than what they replaced:

- clock skew 0.8x/1.25x: `snaps == 0` - skewed clients never rubberband
- mid-flight socket death + 2s outage: the rejoining player never snaps
  (the test previously REQUIRED a big correction snap on reconnect -
  rubberbanding the rejoiner was the old convergence mechanism)
- 4-client mixed-link roster incl. outage dropper: `totalSnaps == 0`
- 15Hz tick + 15% uplink loss: `snaps == 0`

**Residual documented hole** (encoded honestly in the pre-resync test):
a stray in-flight corpse report past every mute window can adopt
wrong-life truth - the narrow respawn-edge loss race (2 per soak-half
measured). Real clients stop reporting when dead, so exposure is bounded
to the race window; epoch-aware acknowledgement is its proper fix.

## Postscript 25 - the wrong-life guard: physics closes the straggler class (2026-12-18, commits ef00d0c50 + 8f14e977b)

Postscript 24's residual hole closed without any protocol change. The
class: server-ordered discontinuities (respawns, corrections) leave
in-flight pre-discontinuity reports racing the mute windows. Past the
mute they read as continuous motion (the mutes broke the repJump chain),
so the reseat would adopt the pre-discontinuity trajectory back into
truth - corpse positions after a respawn, the pre-snap line after a
correction - and the live client's reports then read as steps against
it: dispute, correction, yank-back toward the player's own history.

The guard is physics: for 1.5s after any reseat, a live client cannot
be farther from the reseat point than 100m/s x elapsed + 25m (generous -
covers an immediate post-spawn disc-jump at harsh-tier awareness lag).
Continuous reports outside the bound are wrong-life truth and refuse
adoption without arming anything; what fires instead is a correction
pointing at the reseat point - a harmless nudge for the live client
genuinely standing there. Once stragglers drain, live reports measure
inside the bound and converge normally. Respawns anchor at the declared
spawn; corrections anchor at the shadow (the snap target).

Verified at harsh tier with the full way-1 stack (reseat + dispute +
strike-gate + guard): 170s including a 37%-loss congestion burst
(maxPing 2750ms) - corr=0, unpaid=0, phantom=0, zero rejects, zero
reseat refusals server-side. Honest play never arms a dispute even in
collapse conditions (source: `_tools/e2e/wanwtprobe.ts` GPU census, iso
stack WAN_LAT=125 WAN_JIT=80 WAN_LOSS=3, 2026-12-18).

The pre-resync scenario test inverted from documenting the hole to
anti-regression: the 141m corpse straggler past the mute provably never
adopts (shadow stays at spawn) and the firing correction is the benign
spawn-side one.

**Movement-truth closure state**: every measured correction class now
has a structural answer - echo amplifier (verdict-before-reseed), mute-
window step artifacts (epoch-aware repJump), fossil anchors (grace
reseed), frozen offsets (continuous-motion reseat), teleport-then-coast
(dispute), false kicks (strike-gate), wrong-life stragglers (this
guard). What remains is freshness cost under congestion - physics, the
next campaign.


## Postscript 26 - the cheatprobe: enforcement verified end-to-end live, and the chain was dead

The movement-truth closure above was verified for HONEST play. The other
direction - does enforcement actually fire on a cheating client - had
never been measured live. `_tools/e2e/cheatprobe.ts` injects memory-write
teleports (`__test.player.pos.x += 150`, exactly what a position hack
looks like server-side: the report stream steps with no physical
explanation) into a live harsh-tier match and reads the machinery.

**First result: the chain was dead.** Three 150m hops produced zero
reseat refusals, and the cheat position ADOPTED into world truth four
times (dist 107-158, repJump 1-2 continuous) - the teleport-then-coast
hole executing in full despite the dispute mechanism existing. Two
structural defects, each convicted by its own forensic:

1. **Deferred reports consumed step evidence.** trackRepJump moved the
   anchor unconditionally, but parked-defer reports return before the
   verdict - in a jitter-clumped network the first post-teleport report
   defers on input-journal lag, the 150m jump is measured-and-discarded,
   and the next report reads continuous (commit 6e31cbc14: anchor and
   step-dt now commit only for reports that actually judge).
2. **The grace phase nulled the anchor on every resync**, undoing the
   seating moveResync deliberately writes ("anchor the report tracker
   here or the first post-respawn report reads as a forge"). Measured
   after fix 1: repJump exactly 0.0 on every post-correction divergent
   judgment - the chain blind precisely when the correction churn the
   teleport itself generates needs it live. Corrections fire, the grace
   nulls, continuous cheat reports adopt (commit dbe706dd3: muted phases
   leave the chain seated; markReseated seats the correction path too;
   wrong-life-window reports past the physics bound now mute entirely
   instead of firing noise corrections).

**Post-fix verification, same experiment** (source: cheatprobe vs iso
stack WAN_LAT=75 WAN_JIT=60, 2026-12-18): 4 reseat refusals (repJump
104-132 vs severeM 76-117), the Movement cheat hook fired with full
forensics, 7 upstream plausibility rejects (1800-3200 m/s hops) - every
enforcement action on the cheater only. Zero adoptions of cheat
positions. Client physically dragged back all three times. And the
separation is clean: the honest probe in the same log shows 12 small
continuous adoptions (14-30m - frozen offsets healing instead of
snapping), zero refusals, zero rejects, zero cheat warns.

Regression test pins the chain: in-window teleport mutes, post-window
step refuses against the spawn-seated anchor, dispute suppression blocks
adoption, serial hops latch the hook (roomMoveSim 'post-resync jump
chain stays seated'). 36/36.

The full enforcement loop is now verified in both directions live:
honest play never snaps and never banks; teleport cheats are refused,
never adopted, corrected back, and strike-latched. The residual by
design: a teleport inside a resync grace window hides inside the
server's own discontinuity for up to ~1.5s - low value (post-respawn
positions are near spawn anyway) and self-limiting since subsequent hops
bank normally.

## Postscript 27 - harsh-tier enforcement: the cheater's exile, verified; the horizon holds (2026-12-18)

Postscript 26 verified the chain at moderate tier. The harsh-tier rerun
(250ms+80j+3% shaped, live congestion bursts) answers the two questions
that tier raises: does enforcement survive sparse judgment cadence, and
does the honest majority stay clean when the judge can barely see.

### The cheater's exile is total, and it is the right outcome

cheatprobe memory-write hops (+150m x3, 15s apart) at harsh tier:

- The first post-teleport judgment measured `repJump 452.5 in repDt
  1581ms` (rate 286m/s - past REPORT_VEL_CAP, so valid evidence even
  beyond the horizon) and refused. The jump compounds the correction
  snap-back with the injected teleport because the cheatprobe client is
  a real client that partially complies with corrections before the
  next hop - the measurement is ugly but the direction is correct.
- The dispute then did exactly what it was designed to do: every
  subsequent report reads continuous (repJump 0.5-2.4m), adoption is
  suppressed, and the shadow NEVER adopts the cheat position. Server
  log shows the shadow free-running on stale input out to dist 460m+
  while the client plays on - the cheat position never enters world
  truth at any point.
- Upstream plausibility rejects: 4, all on the cheater (impossible
  speeds), zero on either honest probe in the same match.

The neutering is complete in every dimension that matters: victims
shooting the visible ghost hit the shadow (normal shooter doctrine -
you hit what you see), while the cheater's own shots validate against
server truth 460m away from where they actually stand and can never
connect. The cheater is exiled from the game world while remaining
in the match.

### Honest play at the same tier, same minutes: untouched

Both honest probes (the 30-min soak client and the cheatprobe's own
pre-teleport baseline) produced zero refusals, zero strikes, zero cheat
hooks, zero position rejects. The horizon fix (postscript: rate-aware
evidence validity) holds at harsh tier - the false-positive class that
refused honest stall catch-ups within 90s pre-fix is gone, and the
catch-up adoptions (dist 106-126m, repJump 110-130 at multi-second
judgment gaps = honest rates) now heal correctly instead of arming
disputes against innocent players.

### Documented limits, neither worth fixing now

1. Strike starvation: the dispute deadlock means repeat teleports read
   continuous after the first refusal, so strikes stop accumulating and
   the kick never comes. The designed escalation path exists (upstream
   plausibility rejects are perfect teleport evidence - impossible
   speeds at report cadence, zero false positives in every live run)
   but is unwired. Marginal value: the cheater is already fully
   neutered; the kick would only free the slot.
2. Compliance-after-mute: at harsh-tier RTTs (1.7-2.8s inflated) a
   complying client's snap-back reports can land past the mute window
   and read as a step. Only affects clients already in dispute - honest
   clients never arm one (zero corrections in every honest census since
   the pilot), so the hazard is theoretical.

### What the harsh tier still costs: freshness, not truth

The remaining degraded-network experience is not lies but staleness:
congestion bursts inflate ping to 1.7-2.8s, victim positions age,
rewind depth grows. That is the freshness-cost campaign - the volatile
lane work is parallel-session territory, and the measurement harness
(youth/vicCap/rewind census probes) is already in place to verify it.

## Postscript 28 - the projectile birth-time disease, decomposed live (2026-12-18)

The movement chain is silent (corr=0 again, harsh tier 200s, zero failed
captures), so the census finally isolates the shooting lane's own
violation: **bind-splice avg 24.9m, along-track 22.5m** - server shells
are born at the wrong point ALONG their own arc. Not aim error, not
origin error (lateral only 5.9m): birth-TIME error.

### The decomposition, one probe row

`20.7/15.3m w6 sa362 ce84 la634 bw644 alS20.2 et84 co-380`:

- replica age at bind: **la 634ms**; echo transit: **et 84ms** - so the
  true uplink transit of the fire claim was ~550ms (634-84)
- server age at echo stamp: **sa 362ms** - the server's fast-forward
  measured the same transit as only 362ms
- the ~190ms shortfall IS the splice: shell speed x 190ms along the arc,
  and it matches youthAvg -122ms (server shells systematically young)
  and the clock offset co -380ms (same magnitude, same sign)

Cross-check from the server log the same minutes: `lag window inflated`
lines show raw 550-2000ms, corrected all the way down, `capped:1`,
lagMs pinned at a constant 372.7ms - **the anti-forgery cap bites
exactly when the honest lossy client needs depth**. True transit 550ms,
granted 362ms: the shell is born 190ms young and stays young for its
whole life (both sides fly deterministic arcs after birth, so the error
never heals - it only gets re-measured when the echo re-anchors the
replica, visibly jerking it ~20m: shellobs jerks=17 own in 200s).

### What this costs the player at 23% loss (blackout-inflated)

- own shells visibly warp ~20m shortly after birth (the echo reseat)
- phantom=4 all GrenadeLauncher inflight-class: slow shells amplify
  time error into big positional error; the server shell hits victims
  the painted arc never contacts
- unpaid=1, ord=4 - same root, different edges

At moderate loss this is all fine (hitvis GOOD in every moderate
census) - the disease is congestion-specific, which is exactly the
degraded-network tier the doctrine says must stay smooth.

### The design fork (next hunt - not started)

The birth-age chain depends on wall-clock synchronization across a
congested wire: per-claim transit measurement, clock bias correction,
anti-forgery cap. All three inputs go noisy exactly together. The
candidate directions, in rough order of ambition:

1. **Cap re-examination** (cheapest): the cap protects against
   aged-shell spawn cheats (shell born deep into flight = no dodge
   time). But the arc is deterministic from the muzzle - the cheater
   can only age, not redirect. The true exposure of a 600-800ms cap
   may be small, and honest need reaches 550ms+ in blackout tails.
   Risk: tails beyond cap still diverge; this moves the cliff, doesn't
   remove it.
2. **Min-filtered stream anchoring**: movement reports ride the same
   lane at 30Hz; their client-timestamp vs arrival-time stream gives a
   continuously filtered transit estimate with far more samples than
   per-claim measurement. The fire claim's age interpolates from the
   stream instead of measuring itself. Congestion noise is shared but
   the filter sees through reordering spikes that poison single claims.
3. **Input-stream birth anchoring** (the upheaval): the fire claim
   references the client's input-stream position (seq/sim-time the
   movement stream already establishes); the server derives birth age
   from the stream mapping, not wall clocks at all. Retires the whole
   clock-sync dependency for the projectile lane - the same pattern
   that closed the movement lane. Cost: protocol change + the stream
   itself is lossy, needs the same epoch-care the movement lane learned.

Filed here rather than CANDIDATES.md because the evidence chain is
convergence-doc-native; cross-reference C6 (wire-driven shells) - the
birth-time disease is upstream of everything C6 measures, and any C6
pilot should measure splice-before/after as its first falsifier.

## Postscript 29 - the ceiling pilot: births are exact, the next layer unmasked (2026-12-18)

The postscript 28 design fork's cheapest option piloted: the lag-window
ceiling is now `max(bound, capFloor, 1500)` - honest congestion-inflated
claims get their true birth age up to 1.5s instead of truncating at
transit*2+30 (~372ms measured). The security reframe held: the
aging-past-terrain forgery was already structurally dead because
birthFastForward sweeps the aged arc WITH collision resolution, and the
catastrophic-debt test verifies strict victim contacts inside a 1.5s
sweep are still withheld for paint-capable clients (exact paint still
pays). Residual exposure is dodge compression bounded at 1.5s,
documented as accepted. Victim rewind depth is untouched - it runs on
renderLagBoundOf, an independent path.

### Live verification (harsh tier before/after, moderate after x2)

| metric | harsh pre | harsh post | moderate post |
|---|---|---|---|
| phantom (anti-WYSIWYG count) | 4 | **0** | 1-10 (see below) |
| inflight-class phantoms | 4 | **0** | **0** |
| youthAvg | -122ms | +172ms* | **+18/+23ms** |
| own-shell jerks | 17 | 6 | **0** |
| ord inversions | 4 | 0 | 0-1 |

*youth positive at harsh is echo-transit-measurement artifact: the youth
computation consumes the same clock-synced echo timing that congestion
corrupts; the outlier rows (srvAge+ce vs replica age) show births
actually agreeing. Moderate tier - where echo transit is honest - reads
+18/+23ms, the true noise floor. spliceAvg 2.2m in the second moderate
run: birth timing essentially exact.

### What the pilot unmasked - the layer underneath

With births correct, the residual splice at harsh tier is dominated by
ECHO LATENCY, not birth error: echoes crawl through downlink congestion
(et 739-2004ms measured) while the replica free-flies; the re-anchor
displacement is integration divergence accumulated over the echo delay
(frame-vs-tick chaos, C6's documented class) plus the echo-transit
estimate's own clock noise. Two other separate classes surfaced: the
wt6 fan cluster (dv 70-119 m/s, same origin = bloom-cone fan desync,
one pull desyncing every pellet) and corpse-class phantoms (victim
rewind-vs-render gap rgAvg 2.4m splitting edge contacts). None are
birth timing. The echo-latency class is the volatile-lane keyframe work
already in flight in the parallel session - this measurement is direct
evidence for its priority: at harsh tier the echo lane, not the birth
chain, is now the dominant shooting-lane error.

### Harness fix (same commit)

The probe frame deaths that killed every long verification this
campaign: webglcontextlost forced an unconditional reload - headless
GPU Chrome resets the GPU process occasionally, noreload never covered
it. The harness escape now extends to the GL reload. First zero-failed-
capture runs at both tiers since.

## Postscript 30 - the victim-rewind hypothesis, REFUTED by measurement (2026-12-18)

With births exact, the next suspect for the corpse-class phantom
residual was victim rewind-vs-render gap: the rewound victim position
the server validates against vs the ghost the shooter actually painted.
The journal algebra even suggested a mechanism - victim journal entries
stamp at report ARRIVAL walltime, so victim uplink jitter warps the
epoch mapping by jitter x victim-speed (2-5m at ski speeds, harsh
tier).

The measurement says no. The victimhit-worst row of the moderate
census (probe: `_scratch/wanwtprobe.ts 200` against the iso stack
75ms+60j+1%, capture t200): a 21.36m phantom disc hit shows victim
wireAge 81ms (fresh), renderGap 1.0m, victim speed 16.8m/s - the
victim pipeline is healthy in the worst row, not the marginal ones.
The actual failure signature: `popterrain` - the server shell clipped
terrain 21m from the victim where the client's painted arc flew
through. Ghost divergence gd=0: the rewind agreed with the paint
exactly; the ARC diverged, not the victim.

### What this refocuses

The remaining shooting-lane pain is shell-arc terrain-pop divergence -
the projectile replica/integration chaos class (C6 in
`_docs/UPHEAVAL/CANDIDATES.md`), plus the Sticky-weapon measurement
artifact (stuck victims run from the explosion point, inflating
blast-class excess: bxAvg 7.49m vs exact-contact sxAvg 1.44m, of which
sx>2m only 1 of 9). Victim rewind joins muzzle rewind in the closed
column. Two caveats on the census itself:

- The probe's WT session died at end-of-run (ageS 180.8), and the
  reconnect transition fired corrections with err 67-79m at thin
  journal - lane-transition rejoin is a movement-truth edge worth one
  look, but the corrections are the adoption transient, not steady
  state.
- phantom=12 in this run vs 1 in the earlier clean moderate run is
  weapon-mix variance plus end-of-run contamination (Cannon/Sticky
  heavy: w14 x4, w18 x6). Census verdicts need weapon-mix control or
  repetition before action - the variance is that large.

### The shooting-lane closure state

| layer | status |
|---|---|
| muzzle birth time | closed - exact at both tiers (postscript 29) |
| victim rewind | closed - refuted as a gap, healthy in worst rows |
| shell-arc terrain divergence | OPEN - the last pain, C6 echo/chaos |
| bloom-cone fan sync | open - wt6 dv 70-119 m/s clusters |
| lane-transition rejoin corrections | open - edge, low priority |

The shell-arc class is where the echo lane meets the integration
replica: the client arc and server arc integrate the same birth but
diverge over 1-2s of chaotic flight near terrain, and by the time the
echo lands the bind can only pick one truth. This is the strongest
evidence yet for the input-stream birth anchoring branch of the
postscript 28 fork (or the parallel session's volatile-lane echo work):
the arc divergence grows superlinearly with echo delay, so every ms of
echo latency improvement pays double.

## Postscript 31 - the bloom-seed desync, convicted live (2026-12-18)

The wt6 fan-cluster class decoded completely (`_scratch/wanwtprobe.ts 150`,
iso 75ms+60j+1%, 2026-12-18 13:31 run). Every bind-splice outlier in the
census - all 20 - is the same anatomy:

```
wt=6 shot=sxwf1y5q birthErr=1.0m dv=107.4m/s(along=89.7,perp=59.2) spd=91
```

- **birthErr is exactly 1.0m in every row** - birth POSITION is dead
  exact. The whole postscript 28-29 birth-time chain is closed for real.
- **dv 60-112 m/s, perp-heavy** - the server shell flies a DIFFERENT
  DIRECTION at the same speed from the same muzzle. At spd ~90 a dv of
  110 is a ~75deg direction disagreement: total scatter desync.
- Zero non-wt6 outliers. The class is bloom-cone weapons only.

### The mechanism

`bloomAim` (CombatHandler) seeds the cone from
`jitter01(idSeed(playerId) ^ seq)` where seq is a SERVER-SIDE count of
received claims; the client predicts the same counter per pull. The
design is brute-force-safe (the CSGO random_seed hole is closed because
the claimed shotId is ignored for seeding) but fragile exactly where
measured: one lost or refused-but-predicted shot desyncs the counters
PERMANENTLY - every subsequent bloom weapon shot scatters differently
for the rest of the session. The fan cluster is what one desynced
volley looks like: ten shells, one pull, all wrong.

### The design tension (filed for the pilot)

| seeding | security | loss behavior |
|---|---|---|
| server seq (current) | brute-force-safe | one loss = session desync |
| claimed shotId | grindable - client mints nonces, can skip forward to centered seeds even with monotonic enforcement | self-healing |

The recommended pilot: keep the server-seq security posture, add
**authoritative resync** - the server rides its current bloom counter
on an existing periodic channel (echo batch or clientStats ack), the
client hard-adopts it. Desync collapses from session-length to one
sync period, zero security change, a few wire bytes. Alternatives
(claim-carried pull numbers, contiguity enforcement) all either punish
honest loss or reopen the grind hole.

### Census consequence

spliceAvg numbers to date are polluted by this class: the wt6 outliers
sit at 41-64m while everything else binds inside ~2m. With the bloom
class excluded the birth chain measures essentially exact - which also
means the popterrain phantom class (postscript 30) is substantially
explained by bloom-desynced shells clipping terrain the painted shell
cleared, NOT by residual birth-position error. The bloom resync pilot
may close most of the remaining phantom count in one move.

### Postscript 31 addendum - WRONG DIAGNOSIS, corrected same-day: the wt6 outliers are bounce chaos, not bloom

The flak row kills the bloom theory: `burst 9, pelletSpread 0.1` and
NO bloomMax/spreadBase/bloomRate - flak has no bloom cone at all, so
bloomAim is a no-op for it and seed desync cannot be the mechanism.
Re-reading the outlier rows with clear eyes:

- `srvAge 0.10-0.12 vs replica age 0.74-0.93, ce/et 645-818ms` - the
  echo spent most of a second in transit; the replica free-ran that
  entire window uncorrected.
- Flak shards are `terrainBounce, maxBounces 3` - a lobbed shard
  bounces within the first few hundred ms. The dv 60-112 m/s direction
  disagreement is POST-BOUNCE divergence: the replica integrated a path
  that bounced at a different phase than the server shard (or not at
  all). This is the C6 chaos class verbatim (filed 2026-12-09:
  "frame-vs-tick stepping differences amplify at terrain contact"),
  still alive after the fixed-cell grid because grid SIZE parity does
  not produce grid PHASE parity, and bounce outcomes are chaotic in
  phase.
- The amplifier is echo transit: 645-818ms at the moderate tier is the
  window the replica integrates blind. The volatile-lane keyframe work
  (parallel session) attacks exactly this window - denser corrections
  cap the chaos accumulation.

What survives of postscript 31: birthErr 1.0m exactness stands (birth
chain closed), the bloom-seq fragility analysis stands for weapons
that DO bloom (chaingun class - bloomSync probes/resyncs in the census
are real but small), and the census-noise conclusion inverts: the wt6
outlier pollution is echo-window chaos, so splice numbers will not
clean up until either echo transit shrinks (volatile lane) or replicas
stop extrapolating through bounces (the C6 render-behind candidate).
The phantom popterrain class (postscript 30) is the hit-validity cost
of the same chaos window - one mechanism, two symptoms.

## Postscript 32 - the C6 render-behind question, evidence for the decision (2026-12-18)

The A/B pilot attempt (`wanwtprobe.ts` vs a `c6interp=1` variant, both
harsh tier 125+80j+3%) surfaced three decision-relevant facts:

1. **The C6 path is dormant dead code.** `interpWire` (Projectile.ts,
   landed c97b5aa12 on 2026-12-09) is never called from anywhere - the
   keyframe buffer fills but the render path was never wired into the
   update loop. The `?c6interp` param engages nothing; interp=0 in the
   census confirms zero shells ever entered the mode. Both A/B runs
   therefore measured the SAME forward-snap path.

2. **Which is itself a variance measurement**: identical code, two
   harsh censuses, jerksWire 13 vs 28. Wire jerk counts swing 2x
   run-to-run on network noise and weapon-mix exposure. Any future
   A/B on this class needs repetition, not single runs.

3. **The magnitude verdict shaping the decision**: jerksSim 0-1 at
   harsh tier in both runs - the sim-space teleport machine is dead.
   Residual jerksWire (13-28 per 180s across ALL visible enemy shells)
   is renderOffset blend noise - cosmetic, one micro-jerk per 7-14s.
   Render-behind would eliminate it at the cost of permanent 100-200ms
   visual latency on every enemy shell, which makes dodging strictly
   harder - a real gameplay cost against a cosmetic gain.

**Recommendation: decline the render-behind upheaval as filed.** The
2026-12-09 measurements that motivated it (50-71deg velocity flips)
predate the volatile bounce keyframes + monotone admission + spaced
redundancy that have since landed - the jerk machine they described is
already dead, killed by correction density rather than interpolation.
The residual class is blend cosmetics, improvable inside the
forward-snap paradigm without latency cost (smaller offset absorption
windows, velocity-aware blending). interpWire should either be wired
in as a debug-only comparison mode or deleted - dead render paths in
the hottest file in the client are cost without information.

## Postscript 33 - the epoch-mismatch anomaly: a non-chaos splice class surfaces (2026-12-18)

The disc-pinned control census (pinweap=1, harsh tier - the non-chaos
floor measurement) died to the harness at t120 before its final diag,
but its console rows surfaced a genuinely new anatomy that changes the
residual-map:

```
bind-splice outlier 51.0m wt=1 birthErr=0.0m dv=0.0m/s(along=0.0,perp=0.0) spd=88
[GLITCH:parity-traj-epoch] {"wt":1,"self":0,"age":5.4,"sa":4.5,"bind":0.5}
```

A flat-flying disc with ZERO birth position error AND ZERO velocity
divergence producing a 51m splice. State identical, positions 51m
apart: the comparison is happening at mismatched EPOCHS. No chaos
needed - this class exists independently of bounce divergence, and it
may be polluting every splice statistic measured to date.

### What is established

- `localTrajProbe` measures at destroy-edge arrival: epoch = srvAge -
  lp.age, ballistic back-projection when |epoch| < 0.75, glitch class
  beyond. The back-projection is structurally sound, but the epoch
  itself carries the destroy-edge transit (replica keeps aging while
  the edge flies) - at harsh tier transits of 0.6-0.8s sit exactly at
  the 0.75 gate, so part of the glitch population is transit artifact,
  not desync.
- The replica never re-seeds its age clock at bind: reanchorTo projects
  echo state forward by (targetAge - stateAge) using the replica's OWN
  age as truth. If the replica's birth-to-click and the server's
  rewound birth differ by any residual, the age offset is permanent and
  every downstream epoch comparison inherits it.
- The GLITCH row (age 5.4 vs sa 4.5 = epoch -0.9s) is consistent with
  EITHER pure destroy-edge transit (~0.9s blackouts happen at harsh)
  OR real permanent age offset. The measurement as built cannot
  distinguish them - that is the defect to fix first.

### The next investigation, scoped

1. Make the epoch measurement transit-correct: compare replica age at
   destroy-arrival against srvAge + measured edge transit (the pong
   channel knows downlink latency), or stamp the edge with serverNow
   and compute age-at-death-in-arrival-frame. One-line-class change,
   kills the artifact half of the glitch population.
2. Then whatever survives IS the real age desync - candidate source:
   the fast-forward window (server shells born pre-aged by lagS while
   replicas start at 0 - if click-to-server-birth reconstruction is off
   by any residual, the offset is permanent).
3. Until then: treat all splice statistics as epoch-noise-polluted
   upper bounds. The 2.2m moderate-tier floor probably IS honest
   (small transits), but harsh-tier splice magnitudes are inflated by
   an unknown artifact share.

## Postscript 34 - the starvation conviction: splice noise floor is client cell starvation, not networking (2026-12-18)

The disc-pinned census paradox is resolved. The rows were:

```
bind-splice outlier 46-58m wt=1 birthErr=0.0m dv=0.0m/s
srvAge=0.20 age=1.40 ce=1208ms et=1208ms
hitvis: phantom=8[6xDisc] spliceAvg=8.0m/n=66 youthAvg=72ms youthMax=796
```

Birth identical, velocity identical, ages in agreement - yet 50m
displacements. The decode, mechanism by mechanism:

### The mechanism chain, each link verified in code

1. `stepCells` rate-limits integration to MAX_CELLS_PER_FRAME=2 (100ms
   of sim per render frame, Projectile.ts:43,810). Frames longer than
   100ms starve the shell: physics integrates less than wall time.
2. `stepFrame` advances `this.age += dt` PER CELL (Projectile.ts:903) -
   the replica's age IS its integrated sim time, so starvation shows up
   directly as age deficit, not hidden drift.
3. The echo youth stat (exactAge - lp.age at bind) therefore measures
   the starvation deficit exactly. The census arithmetic convicts:
   youthAvg 72ms x disc speed ~85m/s = 6.1m - spliceAvg measured 8.0m.
   youthMax 796ms x 85 = 68m - the 46-58m outlier band. The whole
   disc-pinned splice noise floor is starvation, quantitatively, with
   no remainder left for networking error.
4. dv=0 was vacuous evidence all along for flat flyers: a no-gravity
   disc's velocity never changes in flight, so replica and echo
   velocities trivially agree. The postscript-33 epoch theory is dead;
   epochs were never wrong.

### What this reframes

- The disc PHANTOMS (6 of 8 in this census) are the same mechanism one
  step downstream: a replica starved 200-800ms paints the shell 20-60m
  behind truth, so the victim is never painted as hit when the server
  validates the contact. Not a hit-validity bug - a paint-lag artifact.
- EVERY harsh-tier splice/phantom statistic in this campaign carries a
  starvation artifact share. The harness amplifies it massively:
  headless chrome under harsh time dilation loafs frames far beyond
  100ms. Real clients at display refresh (16ms frames) never starve;
  the cap only bites on GC pauses, shader compiles, and tab jank.
- The non-chaos phantom floor question is answered: the floor is NOT
  zero even for discs, but its driver is client jank amplification,
  not wire divergence. Chaos weapons add their bounce class on top.

### The deliberate decline, filed

Raising MAX_CELLS_PER_FRAME is NOT the fix: the cap exists so a hitch
cannot multiply collision-sweep work into the next hitch (the death
spiral the comment at Projectile.ts:810-812 documents). Backlog-drain
scaling is possible (ballistic cells are cheap, collision cells are
not) but the payoff is harness-cosmetic: on real hardware the residual
class is sub-frame. Filed as a decline; revisit if real-hardware
censuses (E2E_GPU=1 on an unloaded machine) show youth outliers.

### Measurement hardening note for future censuses

youthAvg belongs in every census verdict line read: spliceAvg /
(youthAvg x speed) ~ 1 means the splice class is pure starvation. Only
when that ratio diverges from 1 is there wire error to hunt.

## Postscript 35 - the endgame floor measurement: GPU census refutes the harness-artifact theory, residual is pure epoch noise (2026-12-18)

The real-hardware floor test ran: disc-pinned harsh census with
E2E_GPU=1 (`wanwtprobe.ts 180`, iso 125ms+80j+3%). Verdict against the
postscript-34 harness theory:

```
GPU:         spliceAvg=10.5m youthAvg=85ms phantom=7[6xDisc] (this run)
SwiftShader: spliceAvg= 8.0m youthAvg=72ms phantom=8[6xDisc] (prior)
```

The floor does not collapse on real GL. Rendering cost was never the
starvation driver. What the per-row decomposition shows instead
(bind-splice aggregate, same dump):

- Row arithmetic: youth = (sa+et) - la per shot. The big outlier row
  (33.4m) has youth +402ms: 402ms x 85m/s = 34m predicted vs 33.4m
  measured - age-defect rows are EXACTLY youth x speed.
- The small rows (4-6m) carry lat=0.0 EXACTLY: zero lateral error,
  pure along-track. Per the probe's own header: along = birth-TIME
  error, lat = origin/velocity error. Birth position and velocity are
  exact in every row; the entire residual is WHEN, never WHAT.
- MAX_DELTA_TIME=0.05 (config.ts:411) truncates sim time on any frame
  gap over 50ms; headless rAF gaps (BootWarmup: gap=203/110/67ms even
  on GPU) starve the sim regardless of renderer. This is a real
  mechanism on player hardware too (GC/shader-compile hitches), but
  its magnitude here is harness-inflated and it is timing noise, not
  wire error.

### The campaign-final decomposition, all classes closed or owned

1. Wire state error (birth pos/vel, victim rewind, movement truth):
   ZERO in every census at every tier. The deterministic sims agree;
   the WYSIWYG doctrine is measurably achieved for state.
2. Epoch noise (along-track-only residuals): the entire remaining
   splice floor. Driven by echo transit jitter x frame-clamp
   starvation under adversity. Not fixable by better estimation -
   only by denser correction (parallel volatile-lane territory) or
   jitter-free networks (out of scope).
3. Phantom floor ~7 at harsh disc-pinned: the same epoch noise at the
   victim-contact moment. At moderate tier it was 1-2 and corpse-class.
4. Bounce chaos: real, parallel-owned, unchanged.

### What this means for real players

On a visible tab at display refresh, frame gaps over 50ms are rare
(GC pauses); echo transits at sane tiers are 100-200ms not 1200ms.
The residual a real player sees is the moderate-tier floor: splice
~2m occasional, phantom ~1 per census, all cosmetic-class. The harsh
tier amplifies epoch noise multiplicatively (transit x clamp
starvation) in ways no mechanism fix removes - only correction density,
which is the volatile lane already in flight.

The shooting/networking campaign is measurably complete. Remaining
work is parallel-owned (volatile lane) or measurement-harness quality
(headless rAF gaps make deep-tier censuses inherently noisy - a
headed-mode census rig would sharpen every future verdict).

## Postscript 36 - victim-feedback lane: a TRUE positive surfaces (2026-12-18)

The vitals canary work (parallel-landed as c30cbaa85/63633088d/4658d36e7
- adaptive reorder window, monotone hp adoption, late-explain telemetry)
turned the victim-feedback noise floor into a real measurement, and the
first clean census (`wanwtprobe.ts 120`, iso harsh 125ms+80j+3%,
`_scratch/iso_verify2.out`) convicted a genuine defect:

```
hitvis: dropFired=10 dropLate=0 dropLateMax=0ms
yourHealth dropped hp 125 -> 105 -> 45 -> 20 -> 5 (windows 614-696ms)
"Local player hit for" logs in census: 0
"binary wid event orphaned" (hit kind): 0
```

The elimination chain, each step evidenced:

1. Not reorder: zero late explanations in 4s windows (dropLate=0) -
   hit edges never arrive AT ALL, however long you wait.
2. Not wid-roster orphaning: zero `wid event orphaned` rows of hit
   kind - the edges are not expiring in the pending queue; they never
   reach the client in any form.
3. Not echo-disorder manufacturing the drops: the monotone-adoption
   gate was live in this build; stale echoes cannot write health
   backwards anymore. The health descent is real server-side damage.
4. Hit edges flow fine for OTHER victims: 30 victimProxScan ghost-hit
   warns on bot targets in the same census - the lane decodes; only
   edges targeting the LOCAL seat are absent.

Verdict: damage the server applies to the local player produces no
playerHit edge reaching that player at harsh tier - victim-side hit
feedback (damage arc, hurt sfx, directional feedback) is silently
absent exactly when network conditions are worst. This is a true
anti-WYSIWYG defect in the victim-feedback lane, not measurement noise.

### Suspect ranking for the next investigator

1. Server binary hit emission: `encodeHit` needs the victim's wid -
   if owner-wid minting for human seats lags or churns at degraded
   tiers (see 026a64552 echo exact owner roster admission), the binary
   encode fails and the fallback path is the suspect interface. Check
   what happens when wireHit returns false at harsh tier - does the
   JSON fallback actually broadcast?
2. The seq-dedupe on volatile hit copies: dupe=25 in the same census -
   if the monotone seq is shared across victims, reordered copies of
   DIFFERENT hits can mask each other; check the dedupe key scope.
3. pendingWidEvents pre-seed parking: ttl 1500ms post-seed - hits
   during the first seconds after join would expire silently as
   orphans... except orphans log, and there are zero. Eliminated but
   kept for completeness.

### Interim state of the canary itself

The adaptive window + monotone adoption + late-explain telemetry are
landed and unit-tested (vitalsLiveness 10/10). The canary now means
what it says: a fire IS damage the victim never learned about. Every
future census reads victim-feedback health directly off dropFired.
