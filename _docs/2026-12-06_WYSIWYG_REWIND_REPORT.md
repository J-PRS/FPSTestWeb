# WYSIWYG Hit Registration: Industry Rewind Models vs Anabatic

Date: 2026-12-06
Context: JP's requirement — "server never rejects a non-cheating direct hit, ever; if the
projectile didn't connect on screen, that's not a hit." Investigation into "clearly missing
yet hitting" reports (visual gaps up to ~8m on Basilisk) converged on victim-render
divergence rather than shell aging. This report maps how industry engines achieve
render-accurate hit registration, what the true-WYSIWYG design entails, and exactly how
far Anabatic is from it.

---

## 1. The invariant everything rests on

Every render-accurate lag compensation system in production depends on one invariant:

> **The remote entity on the shooter's screen is an exact time-shifted copy of the
> server's authoritative history.**

Remote entity at screen time T renders at server-history position at `(T - oneWayLatency - interpDelay)`.
Not approximately — exactly, because the renderer does nothing but interpolate between
two adjacent server snapshots. No steering, no converging blends, no predictive smoothing.
Dumb, exact interpolation.

Given the invariant, hit registration becomes closed-form: the server knows precisely
which historical instant the shooter was looking at, rewinds victims along its own
authoritative history to that instant, and evaluates the shot there. The hit cannot
visually disconnect, because the position tested IS the position rendered — same
history, same time offset.

## 2. The three industry reference implementations

### 2.1 Source engine (CS:GO, TF2) — server-computed rewind

From `player_lagcompensation.cpp` (Source SDK 2013, public):

```
correct  = shooter_latency_outgoing
correct += TIME_TO_TICKS(lerpTicks)   // shooter's cl_interp view delay
correct  = clamp(correct, 0, sv_maxunlag)
targettick = cmd->tick_count - lerpTicks
// validated: if client tick and latency-derived tick diverge >200ms, fall back to latency
```

Key facts:
- Rewind depth = shooter one-way latency + shooter's interpolation delay. Both are
  measured/reported per shooter, per victim-independent.
- `cl_interp` default 100ms — victims render exactly 100ms behind the newest snapshot
  so one dropped packet still leaves two valid bracketing snapshots.
- On buffer starve: linear extrapolation bounded to 250ms, then freeze. The positional
  error during starve is visible as stutter/freeze — it never becomes an invisible lie,
  because interpolation never "catches up" by steering; it just resumes being exact.
- `sv_maxunlag` caps total rewind (default ~200ms-1s configurable): high-ping players
  cannot rewind the world arbitrarily. Accepted cost: victims get "shot behind cover"
  deaths — the price of never rejecting the shooter's honest aim.

### 2.2 Valorant — client-stamped view time

Riot's netcode articles ("Peeking into VALORANT's Netcode", technology.riotgames.com):

- Client and server maintain synchronized simulation timelines.
- **The client sends the exact simulation time it was looking at when it fired.**
  The server rewinds to that timestamp — not to a server-computed estimate.
- The server never trusts positions, only the timestamp, and the timestamp is validated
  against plausible latency bounds.
- Claimed result: "in reasonable networking conditions, near-perfect hit registration —
  the client's prediction almost always agrees with the server."
- Hard cap on rewind depth for the same anti-abuse reason.

Valorant's model is the strongest form of the invariant: the shooter literally declares
which instant they were viewing, and the server evaluates that instant. It removes the
need for the server to model the client's rendering pipeline at all — but it ASSUMES
the client renders exactly at `now - fixedDelay`. If the client rendering deviates
(jitter adaptation, starve), the stamped time must follow the actual render time.

### 2.3 CS2 sub-tick — continuous-time input

Valve's CS2: inputs (fire, jump, movement edges) carry exact sub-tick timestamps. The
server evaluates actions at their true continuous-time instant rather than rounding to
tick boundaries. Eliminates tick quantization error (up to one tick ~15.6ms at 64Hz)
from the firing time itself. Note: Valve only claims tick-rate-independent timing;
community testing shows hit registration still depends on the rewind model underneath —
sub-tick fixes WHEN the shot is born, not WHERE victims are tested.

## 3. What projectiles change (almost nobody does this)

All three references above are hitscan or near-instant weapons. For projectiles:

- TF2/Source: projectiles are simulated server-side in server time, NOT lag-compensated.
  Victim rewind for projectile hits is minimal or absent — players learn to lead.
- Industry consensus: slow projectiles + lag compensation is an unsolved UX tradeoff.
  If you rewind victims against the projectile's travel, you get hits that feel correct
  to the shooter but absurd to victims (killed by a shell that visually passed long ago).

Anabatic attempts something harder than the industry standard: full WYSIWYG on slow
arcing projectiles (Basilisk 80 m/s, gravity, ~1-2s airtime). That requires
consistent-time evaluation:

> At the instant of contact testing, victim position and shell position must be
> evaluated at the SAME time — the time the shooter saw.

Our approximation: fast-forward the shell from fire time to server-now (lag window),
and rewind the victim by (shooter transit + victim render lag - victim transit). Both
halves carry independent error that stacks.

## 4. Where Anabatic stands today (measured 2026-12-06)

### 4.1 Already in place — matches or exceeds industry

- Victim rewind along server history with per-victim lag terms (finer-grained than
  Source's flat lerp: the shooter client reports per-target render staleness).
- Lag-window caps scaled to measured link quality (`bound = transit + 3*tvar + 60`,
  floor `max(40, transit*2+30)`) — tighter than Source's flat sv_maxunlag, same idea.
- Full forensic chain: inflated-window decomposition, slack-payment logging, ghost-delta
  on every credited hit (gd on playerHit), client-side wiregap probe measuring
  victim-model-vs-wire-truth at each confirmed hit.
- Contact-exact swept-segment hit geometry (capsule vs capsule, swept) — beyond
  Source's hitscan point tests.

### 4.2 Measured-clean this round

- Zero inflated lag windows, zero slack payments in live forensic capture.
- Shell aging residual +50-90ms (tick quantization + clock noise) — inside slack.
- Victim render trailing post-convergence-fix: ghostGd mean 0.0-0.5m typical.
- Client-side contact probe: edge distances ~0m on predicted hits (tight).

### 4.3 The remaining defect chain — the invariant violation

The core divergence from the industry model: **our victim renderer is not a pure
time-shifted interpolation**. During fast victim motion (blast knockback at 30-99 m/s,
direction flips), the render position is a steering blend chasing wire truth:

1. Victim gets blasted — wire position moves ballistically at high speed.
2. Renderer convergence steering (even with scaled accel, max chase 0.8s) trails the wire.
3. Render position is now NOT wire-history at any single past time — it's a blend
   between times, effectively off-path.
4. Client reports victim staleness (drift-derived viewLagMs).
5. Server rewinds victim ALONG WIRE HISTORY by that amount — lands at a position the
   victim occupied on the wire but NEVER OCCUPIED ON THE SHOOTER'S SCREEN.
6. Hit pays. Shooter sees a shell connect meters wide of the rendered model. "Clearly
   missing yet hitting" — correct observation, wrong culprit: verification is fine,
   the render/rewind consistency is broken.

The magnitude: victims at 40-99 m/s with 100-200ms of rewind inconsistency = 4-20m of
potential visual divergence. Matches JP's reported ~8m observations.

### 4.4 Secondary residuals

- Tick quantization: server evaluates at 20Hz ticks; shell fast-forward is continuous.
  Up to 50ms systematic residual — at 80-130 m/s that's 4-6.5m transient divergence
  between server shell and client shell positions. CS2's answer (sub-tic
