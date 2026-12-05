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
