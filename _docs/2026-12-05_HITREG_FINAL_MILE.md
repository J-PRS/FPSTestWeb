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
