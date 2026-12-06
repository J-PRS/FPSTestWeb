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
  between server shell and client shell positions. CS2's answer (sub-tick timestamps)
  is the reference fix.
- Explosion/damage visual arrival latency: damage numbers appear 50-100ms after the
  contact instant, during which fast victims move on - inherent perception gap even
  with perfect evaluation.

## 5. The true-WYSIWYG design - what it entails

Synthesizing the industry model and our projectile requirements:

1. **Render invariant restored**: victim rendering must be pure time-shifted
   interpolation. Steering/convergence must be replaced by exact interpolation with
   snap-on-starve. Any deviation between rendered position and wire-history-at-render-time
   must be measurable and reported - or eliminated by construction.

2. **Client-stamped view time** (Valorant model): the shot claim carries the exact
   simulation time the shooter was rendering at fire. Server validates it against
   plausible bounds (latency + interp delay + tolerance) and rewinds to it. This removes
   all server-side estimation of client rendering state - the class of bug where
   renderLag heuristics mislead the rewind disappears.

3. **Consistent-time projectile evaluation**: the shell's position at victim-test time
   must be evaluated at the same instant the victim is rewound to. Either rewind victims
   to the shell's continuous-time position along its arc, or evaluate the shell at
   rewind time - never mix continuous shell time with tick-quantized victim time.

4. **Caps as the anti-cheat boundary**: rewind depth capped by measured link quality;
   view timestamps validated; envelope slack as the only positional leniency. Cheaters
   stamping fantasy times get clamped to plausibility, honest clients never notice.

5. **Sub-tick firing times**: shots carry exact client-side fire timestamps (already do);
   the server evaluates continuous-time rather than tick-snapped where feasible.

## 6. Gap-to-implementation map

| Gap | Fix | Size | Risk |
|---|---|---|---|
| Render invariant broken (steering blend) | Pure-interp rendering with snap-on-starve; delete converge path in favor of exact time-shifted interpolation | Medium | Visible snaps on packet loss - industry-accepted tradeoff |
| Server estimates victim render state heuristically | Shot carries client-stamped view time; server validates + caps | Medium | Protocol change; cheat validation needed |
| Shell/victim time inconsistency (tick quantization) | Continuous-time contact evaluation along shell arc at rewind instant | Medium-large | Physics replay cost per hit test |
| Damage-visual arrival latency | None - inherent; bounded by victim speed x transit | - | Physics, not fixable |

## 7. What this is NOT

- Not a hitbox size problem: envelope tightening (hitMax 2m) is orthogonal - even a
  perfect envelope pays wide when the rewind targets positions the victim never rendered.
- Not a shell over-aging problem: forensics show zero inflated windows post-cap-fix.
- Not slack leniency: zero slack payments logged.

## 8. Recommendation

Implement in order:

1. **View-time stamping** (cheapest, highest value): shot claims carry the client's
   render-now timestamp; server uses it as the rewind anchor with validation. This alone
   eliminates the heuristic-estimation error class.
2. **Pure-interp victim rendering**: replace convergence steering with exact
   time-shifted interpolation + snap-on-starve. Restores the invariant at the renderer.
3. **Continuous-time contact evaluation**: test victim capsule at rewind instant against
   shell arc position at the same instant, not tick-quantized positions.

Each step is independently shippable and measurable via the wiregap/wysiwyg probes
already in the dump: success = wiregap max collapses toward victim-speed x 100ms
(the irreducible interp floor) and stays there even on blasted victims.

---

### Sources

- Valve Software, `player_lagcompensation.cpp`, Source SDK 2013 (public repo)
- Valve Developer Community, "Source Multiplayer Networking" (archived)
- Riot Games Technology, "Peeking into VALORANT's Netcode" (2020)
- Valve, Counter-Strike 2 sub-tick announcements + community verification (gamesenselab)
- SnapNet, "Netcode Architectures Part 3: Snapshot Interpolation" (dual time streams)
- Gabriel Gambetta, "Client-Server Game Networking: Lag Compensation"
- Anabatic forensic data: server_bun/logs/server.log, Alt+Q dumps 2026-12-06


---

## 9. Projectile-specific prior art (added round 2)

JP's instinct was right - this HAS been done before, and one game documented it completely.

### 9.1 ARMAJET - the direct template (Nicola Geretti, "Netcode Series Part 4: Projectiles", 2021)

A competitive multiplayer game where projectiles are the entire game and must hit where
you expect them to. Their model:

- Projectile net state is tiny and spawn-only: instigator, weapon, firing time, position,
  direction+power (<20 bytes once per projectile). No continuous position updates -
  projectiles are fully deterministic, so every endpoint resimulates them from birth.
- **Per-tick rewind world**: "During each projectile simulation tick, all entities are
  rewound to a certain amount of time, the projectiles are moved, collision logic is run,
  and all entities are then placed back where they were." Every sim tick, not once at impact:

  `rewindTime = inputQueueDelay + interpolationBackTime + clientLatency - clientFiringDelay`

  The projectile flies through a CONSISTENTLY time-shifted world for its whole life -
  victim positions at every step match what the shooter was seeing when the shell
  passes them. This is the exact consistent-time evaluation property our design needs.
- **clientFiringDelay**: under high latency the client artificially delays its local
  firing prediction - trading shooter's responsiveness for fairness. The higher the
  client delay, the less server rewind is needed. A deliberate knob we don't currently use.
- `rewindTime` is hard-capped so high-latency players can't hit enemies with a large
  time advantage. Same role as our link-scaled cap.
- They accept the "hit behind the corner" victim-side paradox as the price, exactly
  matching JP's EVER-EVER rule priority ordering.

### 9.2 Overwatch - everything predicted, rewind volume culling (GDC 2017, Timothy Ford)

- "The majority of our weapons are not hitscan" - favor-the-shooter applies to projectiles.
- Client predicts EVERYTHING by default including Pharah rockets - opt-out, not opt-in.
  Mispredicted rockets occasionally vanish visually; accepted as worth it.
- Server rewind is cost-culled: each entity maintains a conservative bounding volume of
  its last ~0.5s of movement; only volumes intersecting the shot path get rewound.
  Rewind is orthogonal to damage - doors, payloads, platforms rewind too (blocking geometry).
- **220ms RTT fairness cutoff**: above it, hit impact prediction is disabled entirely and
  the system falls back to extrapolation rather than rewinding victims a quarter second
  into the past. A deliberate fairness clamp at the extreme end.
- Deterministic fixed-step sim (16ms command frames) shared by client and server is what
  makes projectile prediction viable at all - same foundation Anabatic already has.
- Time dilation under packet loss: client speeds up its sim slightly (16ms -> 15.2ms) to
  pour extra inputs into the pipe when the server starves, then dilates back.

### 9.3 What this validates and what it adds to our plan

Validates:
- Per-tick consistent-time evaluation is THE established answer for projectiles -
  not exotic. ARMAJET shipped exactly what section 5.3 describes.
- Our instinct to predict shells client-side matches Overwatch's default-to-predict.
- Caps and victim-side paradox acceptance match both references.

New items worth adopting:
- **rewind-per-tick, not per-hit-test**: our current design rewinds victims when the
  contact test runs, using lag terms measured at fire time. The ARMAJET model rewinds
  the world the same fixed amount EVERY tick - simpler, and consistent by construction.
  The rewind depth becomes a per-shooter constant for the shell's lifetime instead of a
  per-event computation.
- **clientFiringDelay as a fairness knob** for genuinely high-latency players: instead of
  ever deepening rewind past a cap, delay the shooter's local fire visual. We currently
  cap rewind but don't shift any burden to the shooter - on bad links this is the
  difference between "impossible hit rejected" (violates EVER-EVER) and "hit still pays
  but the shooter experienced a small fire delay" (preserves it).
- **Rewind volume culling** (Overwatch): performance shape for per-tick rewinds -
  only entities whose 0.5s bounding volume intersects the shell's path get rewound.
  Relevant if per-tick rewind ever shows in tick profiles.

### 9.4 Sources added

- Nicola Geretti, "Netcode Series Part 4: Projectiles (Lag Compensation and Prediction)", Medium 2021
- Timothy Ford (Blizzard), "Overwatch Gameplay Architecture and Netcode", GDC 2017
- Edgegap, "Game Backend Deep Dive - Overwatch 2016 netcode architecture"
- Overwatch forums, community documentation of favor-the-shooter rewind mechanics
