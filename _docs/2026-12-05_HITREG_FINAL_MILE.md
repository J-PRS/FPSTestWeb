# Hit registration: final mile plan (2026-12-05)

Status at time of writing: the systemic hit-reg arc is closed. Frame hitches eliminated,
loss telemetry honest, death-boundary rewind fixed, fireAt clock oscillation fixed
(worker receipt-time sampling + worker-side pong echo, 11d4de86, deployed everywhere).
Verified live: avg splice 1.4m over 179 shots, zero collapses for fixed clients,
WYSIWYG ghost-hit tier paying out in live combat.

What remains is the final mile - one structural fix and three calibration items,
ranked by leverage. Each is independent; item 1 first.

## 1. Pong-baseline fast-forward window (structural finale)

Problem: the server's lag fast-forward window is derived from the client's fireAt
stamp, which depends on the client's server-clock estimate. That estimate needs
several ping rounds to converge after join, and any residual clock error collapses
the window (srvAge=0) - the one remaining outlier class, seen exactly once in the
final verification match at ~15s into the session (inside the convergence window).

Design: the window should never depend on the client's clock at all.
- Baseline: the unforgeable server-measured uplink transit (pong channel: server RTT/2,
  already tracked as pongTransitEma per shadow). The client cannot influence it:
  it is measured from server-issued ping to client pong arrival.
- fireAt's only legitimate use: measuring EXCESS delay above that baseline
  (resend queueing, batching) - never able to drag the window below the baseline.
  lagMs = max(pongTransitEma + jitter allowance, biasCorrectedFireAtWindow), or
  simpler: lagMs = pongBaseline + max(0, measuredExcess). Exact formula to be
  derived at implementation time from the decomposition data already logged.
- No convergence window: pong transit exists from the first ping round, before
  any shot can be fired.
- Cheat impact: none - a forged fireAt can only INCREASE the window today;
  under the baseline it can increase it at most by the same excess amount.
  The never-reject rule is untouched: the window only grows more accurate.

Server-side only (CombatHandler.lagWindowMs + RoomMoveSim feeds). No client or
wire change. The lagWindow.test.ts scenario harness is the verification gate;
extend it with a case where fireAt is garbage but pong transit is healthy.

## 2. Cone-weapon refuse telemetry per-burst

Today every missing pellet of a cone burst (flak/shotgun) fires a
"body refuse: painted contact rejected" warning even when other pellets of the
same burst paid - 35 fired in one 2min match, almost all noise. The alarm is
unactionable until aggregated per burst: one refuse entry per (shotId, victim),
with pellet hit/miss counts. Small change in projContact.ts bodyRefuse path.
Then the remaining count means something and can be watched in production.

## 3. Calibrated near-miss tolerance

Observed live: a genuine painted hit refused at pd 0.9m vs reach 0.83m (7cm),
wt=46. Reconstruction noise between the client-painted arc and the server-rebuilt
arc is real and measurable - the bind-splice harness now collects exactly this
distribution. Take p99.9 of legit divergence and add it as a tolerance on the
arc-vs-capsule test. Keeps the forge window at the physical minimum while never
false-rejecting. Data first, then the constant - do not guess it.

## 4. Slack-gate calibration from field data

Same measurement applied to the ghost-report reachability slack
(6 + speed*(back+250)/1000 in projContact ghostSpot path) - the one remaining
gate that can theoretically reject a legit hit outright. Validate against the
measured drift distribution; adjust constant if p99.9 legit drift exceeds it.

## Verification harnesses already in place

- _scratch/fieldmatch.ts: prod probe match with autopilot, captures bind-splice
  outliers, birth decomposition, parity misses.
- server_bun/tests/scenarios/lagWindow.test.ts: collapse counter triad, ahead-clock
  convergence, forged deep-past bound.
- Server journal: 'lag window collapsed' per-shot forensics (raw/bias/corrected),
  'body refuse' decomposition fields.

## UPDATE 2026-12-05 evening: items 1-3 deployed, item 1 reframed by field evidence

Shipped in sequence: lag floor at transit EMA (2e36f979), resend-trim of the clock
statistics (ee3f1bb5 - resent claims carry original fireAt and were poisoning
bias to +367ms on a 44ms link), painted-connect (6264b7e4) and its correction
to a 4m flat reconstruction bound (84f1f024) after JP caught the speed-scaled
slack envelope cashing every in-flight shell within 10-15m.

JP's refined rule, verbatim: "if the projectile didn't connect on the screen,
that's not a hit" / "what matters is what I SEE" / no hits at ~10m unless the
deliberate growing hitbox. Consequence parked for the next session: the painted
report is not shell-specific - the structurally correct attribution is the
shell's identity in the ghost claim (wire change on the hot position path,
variable-length aim section already fragile - needs care). With the 4m bound
the residual misattribution is visually small; measure whether it matters
before building it.

Remaining verified-open items: kb-unpredicted knockback desync class (3 in one
dump), join-convergence exposure (first shots before transit EMA exists),
class-locked Lightning reject in JP's dump (confirm intended), the 33%-loss
datagram lane / never-opening bin lane (root transport defect - the resend
traffic everything else works around).

## UPDATE 2026-12-05 late: hitreg arc CLOSED in the field; bounce parity is the last divergence class

JP verbatim after the final deploys: "Now I can actually play the game at last."
Field-verified across his dumps: voided echoes 0, hit-confirmed shells land 0.2-0.4m
from the scored contact, splices avg 0.3-1.5m, hitvis composite verdict live in dumps
(GOOD = voided 0 + spliceAvg < 2m).

The one remaining divergence class, decomposed from his dumps (96m and 194m outliers):
long-flight BOUNCY shells (wt20/35 - fuse bombs, flak shards, mortar arcs). Birth echo
is exact and age stamps agree - but post-birth, client and server integrate bounces
independently (server 5ms substeps vs client frame integration), contact-time
differences produce different reflection geometry, and over 4-5s flights the arcs
diverge chaotically (the 94m lateral component). Server stays authoritative for
damage, so this is visual incoherence + blast-position disagreement, not hitreg.

The structural fix when scheduled: server broadcasts bounce events (projId, pos, vel,
age at contact) and client replicas re-anchor instead of integrating blind. The
birth-echo path already shows the pattern (post-fast-forward echo state). Wire cost:
one small binary event on the reliable lane, only for terrainBounce shells.

Smaller open items, ranked: dmg-echo attribution gaps under cluster weapons (55% in
one dump - one volley, many victim confirms, single prediction stamp); kb-unpredicted
knockback desync; join-convergence exposure (first shots before the transit EMA
exists - floor has nothing to stand on); cone-pellet refuse telemetry noise.

## Bounce-parity deep-dive findings (for the next session)

The keyframe mechanism EXISTS and works: server broadcasts encodeProjBounce per
bounce (projId/pos/vel/age/t), client reseats replicas (projectiles.ts:805+).
JP's dump telemetry: kf=575 seen / 345 unbound / 4-6 deadLate. The unbound count
is mostly STRUCTURAL noise per the code comments: distant shells cull locally but
keyframes broadcast to everyone. DeadLate (the meaningful leak signal) is small.

Yet outliers persist: 96-194m, always long flights (4-5s+), wt20 (Javelin - pierce
dart!) and wt35-class. Open questions for the investigation:
1. Javelin may not bounce at all - if the 96m outlier never ricocheted, keyframes
   can't be the fix and the divergence is smooth-flight integration error, which
   should be impossible on deterministic gravity - suggesting a drag/waterDome or
   pierce-through-terrain path difference instead.
2. If bounces did happen: do keyframes arrive for OWN shells with correct binding
   (own shells bind by registry id - verify the id mapping sp-N matches).
3. Client integration step rate vs server 5ms substeps between keyframes - the
   inter-segment chaos budget may still be too big at high speed.
Evidence lines: 'GLITCH:parity-traj-outlier' in client logs carries m/wt/age/bind/sa.

## UPDATE 2026-12-05 evening: LIVE refusal root cause cornered - shell age vs paint-time misalignment

Evidence from prod journal 16:20-16:21 UTC (JP live, player_2mdk1itwf, watchdog firing):
shots sxz431h37/38/42/46/49/51/53/55 all `painted contact rejected` with drawn=1,
victim gate PASSING (dR 1.3-3.2m inside slack 10-18), but pd 8.7-48.5m at shell
age 0.01-0.12s with lag windows 0.012-0.040s.

Proof of mechanism: for a painted hit at 26m with a 125m/s bolt, time-of-flight is
~200ms - the shell MUST be ~200ms old when the paint report arrives. Measured age
is 10-40ms. The server shell is 150-200ms behind the client arc in wall-time, so
when verification runs, the server shell sits near the muzzle while the victim is
26m downrange - geometrically impossible to connect, correctly refused (nor should
the 2m tolerance pay it: 26m is not reconstruction noise).

Why the shell lags: the lag window is raw(minus)bias floored at transit-2*jitter.
Two candidate causes, both measured-plausible:
1. uplinkBias EMA still inflated from the pre-rxAt-fix oscillation era (it adapts at
   alpha 0.1 and the resend-trim starves it on lossy links - JP at 3% loss resends
   often, so few clean samples feed). corrected = raw - bias shrinks 150ms+ below
   the true arrival-minus-fireAt, and the floor rescues only to transit level.
2. The floor design itself under-ages honestly-delayed claims: real queueing/resend
   delay IS part of when the shell starts existing server-side; aging to transit-only
   leaves the server arc permanently behind the client arc in wall-time.

THE STRUCTURAL FIX (now proven necessary, no longer optional): painted reports must
carry the PAINT TIME stamped in server clock. Verification then tests the shell at
exactly paint-age - no dependence on birth-aging accuracy, bias convergence, or
queueing at all. Bonus: kills cross-shell attribution when combined with the shell
nonce. This is the per-shell attribution design already sketched above, promoted to
the top of the queue. Interim mitigation candidate: decay uplinkBias toward
pong-transit truth faster when few clean samples feed (or reset on client version
change), plus cap bias at a physically-plausible bound (say 150ms).

## IMPLEMENTATION SPEC - timestamped paint verification (execute next, exact steps)

Wire: client painted report (the drawn-ghost claim - see server_bun/src/RoomProjectiles.ts
"Late drawn-ghost report" ~line 634 and client ghostClaim.ts) gains `paintAt` = server-clock
ms (client stamps nm().serverNowMs() at the moment of the painted sweep in projCollide.ts
noteGhostClaim call sites) and `shot` = the shell's shotId nonce (kills cross-shell
attribution too - one paint can no longer cash other in-flight shells).

Server verification rewrite in projContact.ts bodyTry: when a drawn report carries
paintAt + shot matching this shell's pull/shotId, compute the shell's position AT
PAINT TIME ballistically from the birth record (birthPos/birthVel/age math - pure
gravity integration, no dependence on birthLagMs accuracy), and the victim position
rewound to paint time. pd is measured between those two time-aligned states.
Tolerance stays 2m flat. Reports without paintAt (old clients) fall back to current
behavior. This makes verification independent of: uplink bias convergence, resend
queueing, clock oscillation, floor heuristics - the entire srvAge-collapse family.

Client work: ghostClaim.ts noteGhostClaim already records at=performance.now() -
add serverNowMs stamp + the shell's shotId (available at the sweep site - the
projectile being swept has the shooter's shotId). Wire it through the report send.

Tests: drawnGhost.test.ts gains: paint-time verification pays a hit even when birth
aging is wrong by 200ms (simulate lag collapse) - the exact prod failure class.

DEPLOY order: server first (tolerant of missing paintAt), then client.

## UPDATE: probe forensics decode the splice mechanism completely (7b24db7c era)

Probe bind-splice outliers (wt3, 18-30m) all carry birthErr=0.0m + srvAge=0.12-0.14
vs client shell age=0.00-0.05. Positions at birth are EXACT - the entire splice is
the age delta times speed. Decode: the server over-ages the shell by ~70-90ms vs the
client shell's true age. That direction means the client's fireAt stamps lag truth
(clock behind) - the uplink bias correction hasn't converged (probe joins fresh every
match: the join-convergence hole) or is poisoned (JP's idle-tab case).

Pong-transit systematic inflation contributor: ping/pong RTT includes server
tick-drain queue wait on both passes (~50ms at 20Hz average case combined), so
pongTransitEma overestimates true one-way uplink by up to ~25ms - the floor then
over-ages every window by that much even when converged. Correct-by-construction:
subtract the measured tick-drain wait (server knows when the pong was written vs
when the tick processed it) or measure ping turnaround inside the tick pipeline.

Confirmed hierarchy of fixes: (1) wake-gap reset DEPLOYED 7b24db7c protects future
tab-aways but cannot clean an already-poisoned state - rejoin/reload required;
(2) timestamped-paint verification remains the structural endgame - it tests
paint-moment geometry and is immune to this entire age-estimation family;
(3) join-convergence hole: first seconds of any session have unconverged bias -
candidate: seed the bias estimate from the pong channel handshake itself rather
than waiting for claim traffic.

## UPDATE: cannonball (wt14) divergence + point-blank fast-forward gap - the two open classes

DEPLOYED fb86c364: timestamped-paint verification (pt field on aim reports, server
ballistically rewinds shell to paint epoch in latePay). Prod refuse count went to
ZERO after deploy; probe splice avg 1.2m zero outliers. JP dumps: hit=0.2m(n36),
splices 0-1.3m recent, kf unbound fixed (2/456).

OPEN CLASS 1 - cannonball age-ahead divergence: wt14 shell-traj outliers al20-27m
(almost pure along-track, lt<1m) with sa ahead of client age by exactly ~0.3s -
divergence = age gap x speed. Systematic to this weapon. Candidates: (a) bounce
integration mismatch - server 5ms substeps vs client frame-rate contact detection,
the firstBounceVelScale dead-first-skip special case amplifying; keyframes correct
but arcs re-diverge between them; keyframeDeadLate rose to 30 (replica dies early
before correction lands - chaos-divergent early death). (b) echo age mis-stamp
specific to bounce-rewound shells.

OPEN CLASS 2 - point-blank fast-forward gap: victim within speed x lag of muzzle -
the spawn fast-forward carries the shell PAST the victim before any epoch-correct
test runs (swept contact inside FF tests victim at wrong epoch). Evidence: shot
sxaoxxo113 victim 1.5m from birth, shell FF'd 96ms = 11m past, pd 19m impossible
geometry. Fix direction: stepContact inside fastForwardShell must rewind victims to
each substep epoch - the machinery exists (rewindPos).

voided residue: 1-3 per match, concentrated in these two classes.

## CANNON DECODE UPDATE: JP confirms cannonball does NOT currently bounce - bounce
theory is dead. The divergence is pure-flight: sa (server age at echo) runs exactly
~0.28-0.3s ahead of the client shell age at bind, uniform across shots, pure
along-track (lt < 1m). Since ping is 40ms (20ms transit), the 280ms gap is 14x
transit - NOT network. Decode candidates in order:
1. Over-aging at spawn: lag window inflating beyond wall-clock truth for these
   claims (resend latency double-counted, or negative-bias correction inflating
   corrected = raw - bias). But clock bias is per-PLAYER not per-weapon - other
   weapons in the same dump sit at 0.1-0.7m, so a uniform clock cause is
   IMPLAUSIBLE unless cannon shots correlate with resends (1.1s fire interval -
   few samples - low priority traffic?)
2. The echo's srvAge stamp itself is wrong for this weapon path - verify against
   wall time server-side.
3. hitRadiusAt airtime-dependent radius means the along-track error also shifts
   the capsule envelope - amplification of the visual weirdness.
Next session: instrument srvAge vs wall-clock at spawn for wt14 specifically -
one log line per cannon spawn with fireAt/arrival/lag decomposition answers it.
Cannon has NO growing hitbox (confirmed in weaponRows: hitMax only on Bolt/Disc
at 8m/2s, belt variants 0.25) - JP's weird direct hits are this divergence, not
proxy geometry.

## UPDATE late-evening: over-aging cap deployed, residual refuse class cornered

DEPLOYED: lag window cap tightened to transit + 3*jitter + 60ms (was flat 400ms
floor - on perfect links srvAge hit 180ms and server arcs raced 15-40m ahead of
painted arcs, the bombard/cannon/javelin-vanish family). Point-blank fast-forward
epoch fix deployed with it (ffExtraBackMs threading). Refuse log filtered to only
fire when the shell actually swept past the victim unpaid.

Post-filter refuse forensics (wt46 FastDisc, pd 5.7-7.5m at mid-flight, victim
truth EXACT - bots): the residual is arc direction/reconstruction fidelity, not
timing. dir IS already client-claimed and server-used (protocol.ts:157,
CombatHandler:733) - so the remaining candidates narrow to: (a) bloom-skew on
cone/fan weapons - server redraws its own bloom sequence per pellet; divergence
means the server pellet direction differs from the painted one until echo resync;
(b) muzzle/inherit composition mismatch. wt46 concentration implicates bloom.
Next investigation: compare per-pellet echo dirs vs predicted dirs on FastDisc
volleys - bloomBindResync corrects post-bind, but painted hits on pre-bind
windows eat the skew.

JP live experience post-cap: voided 0-2 per match, hit=0.3-0.5m, javelin midair
vanishing explained as over-aging death-at-server-truth-time - verifying fixed.

## 2026-12-05 late session: tab-wake reseat + exact victim epoch

Two correct-by-construction fixes replacing estimation:

1. **Tab-wake full lane reseat** (client b16075b5): the visibilitychange clock
   reseat fixed sync only - replication state (remote ghosts, IFF markers,
   victim interpolation) stayed corrupted after a real freeze. JP's voided=6
   dump with missing IFF markers decoded it: victims painted at stale rendered
   positions, server correctly testing true positions -> refusals with 5-30m
   offsets. Any hidden freeze >3s now tears down and re-dials the lane on
   return: roster heal + fresh seq spaces + grace-slot reclaim converge every
   subsystem by construction. Surgical per-subsystem repair would have been
   the approximation trap again.

2. **Exact victim epoch in painted verification** (server b25205b9): ghostBack
   composes uplink EMA + render-lag report - victim transit to ESTIMATE the
   shooter's view epoch; estimation error x victim speed = 5-30m victim test
   position error for fast movers (the residual refuse class, e.g. victim
   gates passing with pd 5.5-29.8m in probe forensics). A timestamped paint
   already names the exact instant - rewind victim to wallNow - paintAt,
   composite only serves legacy unstamped reports.

Residual observations (probe22, machine-noise caveats): wt18 48.6m splice with
birthErr=20m - birth-position divergence class on fast-moving shooters
(rewindFrame window or thin shadow history); wt5 grenade lateral divergence =
bounce chaos, expected; wt1 Disc 12.4m avg unexplained, watch JP dumps.

## Per-shell attribution (afacf8ff)

Painted reports now name the exact shell that hit: shotId threads
projCollide -> ghostClaim -> aim report (10 fixed ascii bytes extending
the wire paint tail; 30B tail shape owns sizes 30/33/34/37 no legacy
combo reaches - posTailMid tests longest-first) -> server ghostLateSweep
tests only proj.pull === shot. Cross-shell cash-in dead; multi-shell
flights can't cross-pay. Unattributed reports keep the legacy sweep.
Wire roundtrip tested incl. legacy compat. Probe24 on victim-epoch build:
hitvis GOOD voided=0, splice 0.7m, traj p50 0.1m, hit=0.0m(n12).

## Owner-velocity black hole (wire-level)

Client always claimed vel in shotFired but encodeShot never serialized
it - every binary shot arrived vel=undefined, ownerVelOf fell back to
noisy shadow velocity: skiing shooters' shells diverged pure along-track
with matched ages (JP bombard dump al3-6m/0.5s). Fixed flag-bit
extensible after fireAt, legacy-safe both directions. This was the last
structural shell-birth noise: position (rewind frame + claim window),
direction (client-claimed dir), time (paint timestamp), identity
(per-shell attribution), velocity (this fix) all exact now.

## Pierce exclusion hole (2026-12-06)

ghostLateTry excluded pierce shells because they don't detonate - but
the victim payment is the same verification problem. Every painted
javelin hit fell back to the estimate-based swept test (JP overnight
dump: voided=9/90 dominated by wt20, arcs welded at 0.2m - the paradox
that exposed it). Pierce shells now get the paint-exact chord, credited
via piercePay with the swept path's pierced-set de-dup.

## Swept-path exact validation + chord widening (2026-12-06)

Two more pieces of the exact-epoch program: (1) the retro-test chord
now covers birth-aging uncertainty (birthLagMs) - a 50ms chord can't
see an arc displaced 70ms along-track; victim epoch stays paint-exact,
only the shell's flown path widens. (2) ghostSpot validates painted
reports against victim-at-paint-instant when the stamp rides, so valid
reports stop dying in the reachability gate for fast movers - the live
swept test itself is now paint-exact, closing JP's "first target"
objection: even the in-flight verification uses exact epochs.

## Dead-shell graveyard (44957724, 2026-12-06)
JP dump voided=11/129 dominated by wt35 Bombard close-range refuses. Mechanism: direct-only weapons (Bombard/javelin, aoeRadius=0) pop on terrain/body contact in the 20-40ms before the painted report arrives - the retro-test iterated only live shells, and no blast payment exists to upgrade. Hit voided by design. Fix: graveyard of recently-died direct-only corpses (600ms), retro-tested with death-aware rewind epoch (asOf = proj.diedAt ?? wallNow()). Scoped: aoeRadius===0 deaths with no directHitId - splash deaths already paid their neighborhood, direct-hit deaths are resolved.
