# The Three-Layer WYSIWYG Architecture: Exact Hits, Bounded Cheat Surface, Cheap Server

Date: 2026-12-06
Companion to: 2026-12-06_WYSIWYG_REWIND_REPORT.md (industry rewind models, prior art)
Status: design proposal, awaiting implementation go-ahead

---

## 1. The problem being solved

JP's requirements, in priority order:

1. **EVER-EVER rule**: the server must never reject a non-cheating direct hit.
2. **What you see is law**: if the projectile didn't connect on the shooter's screen, it's not a hit; if it did connect, it is. Hits must match the rendered world, not any reconstruction of it.
3. **As cheat-proof as possible within the above.**
4. **No jitter** - victim visuals stay smooth; no snap-happy interpolation.
5. **Dirt-cheap backend**: sudden virality must not kill hosting costs; a small healthy community must be sustainable for years. The server stays a light relay + validator.

The measured defect (see companion report, section 4.3): the victim on the shooter's screen is a steering blend chasing wire truth, not a time-shifted copy of it. The server rewinds victims along wire history by estimated staleness and tests hits there - landing at positions the victim never occupied on the shooter's screen. Visual gaps up to ~8m on blasted victims, correctly observed by JP as "clearly missing yet hitting".

The industry answer (pure interpolation + rewind) fixes correctness at the cost of visual jitter under packet loss - rejected by requirement 4. The naive client-reporting answer fixes both but widens the cheat surface - constrained by requirement 3. This document is the reconciliation.

## 2. The key insight

> **The cheat surface is exactly proportional to how much honest rendering deviates from wire truth.**

If victim renders never deviated from wire-history positions, hits could be tested against wire history alone - zero client trust needed. Every meter of legit render deviation is a meter a cheater can claim within plausibility. Therefore:

- Shrink legit deviation => shrink the plausibility corridor => shrink the cheat surface.
- Report positions honestly => hits test exactly what the shooter sees => perfect WYSIWYG.
- Validate strictly => the corridor is the only exploit room, and it is now small.

None of the three layers alone reconciles the constraints. Together they do.

## 3. The three layers

### Layer 1 - kill deviation at its source: deterministic victim prediction

Analysis of when victim renders deviate from wire truth:

| Victim motion | Driver | Deviation potential |
|---|---|---|
| Blast knockback flight (30-99 m/s) | Pure ballistic physics, no input | LARGE - meters per second of divergence |
| Skiing / jetting / running | Player input | Small-moderate - input changes are frequent but speeds lower |
| Standing / slow movement | Trivial | ~zero |

The critical observation: **the worst-deviating motion class is the most predictable**. Knockback flight is deterministic ballistic physics - gravity, drag, initial impulse. No player input steers it (or input influence is bounded and known). The client can *simulate blasted victims forward* with the shared deterministic sim that already exists for the local player, instead of chasing snapshots through the steering blender.

This is Overwatch's "predict everything" philosophy extended one step further than Overwatch itself took it: not just predicting your own actions, but predicting other entities whose motion is input-free. Blizzard only didn't because their victims are rarely ballistic for seconds at a time - ours constantly are (Tribes-style knockback is core movement tech, not an occasional disruption).

Result: in exactly the situations that produce today's 8m visual gaps, render deviation collapses toward zero. Input-driven motion continues through interpolation + smoothing with small deviation. The render stays perfectly smooth everywhere - no jitter is introduced anywhere in the system.

Cost: client-side sim work only. The server pays nothing. Clients already run these sims for their own player at 60Hz+; a handful of victims is noise even on a laptop.

### Layer 2 - report render positions honestly: hit-testing the visible world

Whatever residual deviation remains (steering during input-driven motion, interpolation artifacts under jitter), the client reports where each victim actually is on its screen:

- Victim render positions ride the existing clientStats uplink, per victim, at the report cadence (already ~2Hz windows; can event-drive on shots fired for freshness).
- The server keeps a short per-shooter buffer of reported victim positions.
- Contact tests read the victim capsule at the reported render position for the contact instant (interpolating between reports), falling back to wire-history rewind when no report exists (old clients, edge cases).

This changes the epistemics of hit validation completely: correctness no longer depends on the render pipeline being simple enough for the server to reproduce - only on being honestly reported. The render can be as clever as future work wants (prediction, smoothing, extrapolation, animation-driven offsets) without ever re-opening this bug class, because every cleverness is automatically reflected in what gets tested.

Bandwidth: positions compress well (delta encoding + quantization). A few dozen bytes per victim per report. At 20 players x 3 visible victims x 2Hz this is single-digit KB/s per client - noise against snapshot traffic.

### Layer 3 - validate against the narrowed corridor, statistically enforce

Because layer 1 collapsed the legit deviation, the plausibility validation can be strict:

- A reported victim position must lie within the corridor: wire-history rewind window (bounded by measured link latency, capped) plus a small slack for interpolation error.
- Corridor width target: sub-meter on good links, scaling with measured link quality.
- **Reference point**: in every shipped lag-compensated game, a 200ms-ping player legitimately shoots at victim positions several meters displaced from live truth. The industry accepts meters of effective positional leniency as normal fair play. Our exploit corridor after layer 1 is smaller than what Counter-Strike hands every laggy player for free.
- Second validation axis: temporal consistency. Reported positions over time must form a plausible smooth path tracking wire truth. A cheater yanking victims toward their crosshair produces erratic victim paths - statistically conspicuous even retroactively, and demo-recorded for review.
- Enforcement can be statistical/retroactive rather than preventive: pay hits optimistically (honest players never notice anything), flag corridor violators for review. In a small healthy community this is practical in a way it isn't at CS scale.

## 4. What this is NOT - explicit non-goals

- **Not per-tick world rewind** (ARMAJET). That model achieves consistency by reconstruction - expensive server CPU per projectile tick, and still only approximate when rendering deviates. We achieve exactness by reporting - cheap server, exact result. The dirt-cheap-hosting constraint specifically favors reporting over reconstruction.
- **Not pure interpolation** (Source/Valorant). Rejected because of the jitter cost. Our smooth rendering survives intact.
- **Not trusting positions absolutely**. Positions are claims within validated corridors, never freeform. The trust expansion over the pure-wire model is bounded, measured, and smaller than industry-normal lag leniency.

## 5. Cost accounting against the cheap-hosting constraint

| Component | Where it runs | Server cost | Scaling behavior |
|---|---|---|---|
| Victim ballistic prediction (L1) | Client only | zero | zero at any scale |
| Position reporting (L2) | Client uplink | bandwidth only | linear, small, compressible |
| Corridor validation (L3) | Server arithmetic vs stored history | negligible CPU | linear, sampling-based if ever needed |
| Per-tick rewind world (NOT chosen) | Server sim | high CPU per projectile | quadratic-ish with projectiles x victims - rejected |

The server remains what it is today: a relay + validator with a rewind buffer it already maintains. No new simulation work. Sudden virality scales bandwidth roughly linearly - the same shape as today's snapshot traffic.

## 6. Risk register

| Risk | Mitigation |
|---|---|
| Victim ballistic prediction diverges (terrain interaction, mid-air input influence) | Fall back to wire-anchored rendering on divergence detection; bounded influence of victim input during knockback is measurable and can be modeled if real |
| Cheat corridor wider than estimated on bad links | Corridor scales with measured link quality, not flat; retroactive statistics catch systematic exploiters even when individual hits are ambiguous |
| Report bandwidth at scale | Delta+quantize; event-driven freshness on shots; sampling validation |
| Victim-side paradox deepens (hit further around corners on victim screen) | Accepted by design priority - same tradeoff already in the EVER-EVER rule |
| Implementation complexity in the hottest path | Layers ship independently; each is measurable via the wiregap/wysiwyg probes already in the dump |

## 7. Sequencing and measurability

1. **Layer 1 first** - pure client-side, zero protocol risk, immediate large win on exactly the observed defect class (blasted victims). Measurable: wiregap max on high-speed victims should collapse in the next dump round.
2. **Layer 2 second** - protocol addition, moderate size. Measurable: wysiwyg edge distances on server-paid hits (currently invisible) become measurable and should read ~0 by construction.
3. **Layer 3 with 2** - validation is part of the same protocol work.
4. Re-evaluate whether anything remains for per-tick consistent-time evaluation. Expectation: unnecessary.

Each step ships independently and is reversible. Nothing here invalidates today's forensic chain - it becomes the measurement harness that proves each layer.

## 8. Relationship to prior art

| Technique | Source | What we take |
|---|---|---|
| Predict everything, including rockets | Overwatch GDC 2017 | Layer 1 extends it to input-free victim motion |
| Never trust client positions | Valve / Riot | Modified: trust positions within validated corridors smaller than industry-normal lag leniency |
| Client-stamped timing | Valorant | Analogous trust shape applied to positions instead of time |
| Per-tick rewind consistency | ARMAJET | Goal adopted (consistency), method rejected (server CPU) |
| Fairness caps on rewind depth | All three | Adopted as corridor scaling by measured link quality |

The honest novelty claim: predicting victim ballistic motion client-side to shrink the trust corridor is, as far as the research found, not documented in shipped games - because few games have victims who are ballistic for seconds at a time as core movement. Tribes-like knockback physics create both the problem and the opening for this solution.

## 9. Post-script: the ghost-render divergence lesson (2026-12-06 evening)

The architecture's deepest implementation bug found to date was a layer interaction nobody designed for: **client hit-sweeps tested `ghostPosition` (the un-led wire sample) while Layer 1 renders victims forward-led (`sample + v x lead`)**. The sweep target and the render target were different positions by exactly the lead distance (5-20m at victim speeds). Hits connected on invisible trailing ghosts — the "hit someone far from his model" class, now with a complete measurement chain:

- Server arc-tube payments: pd = st 9-24m *timelessly* — victim never near the shell path even ignoring time.
- Warp covariate zero, arcDev ~0 (shells fly true arcs), bloom-desync dead (bind-splice small, trajDiv pure along-track).
- dR small (paints validate near rewind truth) but dL 3.8-5.8m — renders remain net-stale vs live truth.
- Client trajDiv p50 1.1m — reconstruction is healthy; the contradiction was unresolvable until the sweep/render target divergence was named.

**The invariant this teaches**: any system that renders entities away from their wire positions (lead, prediction, extrapolation) MUST sweep hits against the rendered positions, or hits register where nothing is drawn. The sweep target and the render target are the same object or the game lies. This is now the zeroth law of the WYSIWYG architecture — it precedes even the lag-compensation questions, because no amount of correct server validation can fix a client that sweeps what it doesn't draw.

**Measurement-web lesson**: the spacetime probe (st) proved uninterpretable because victim renders are not any fixed epoch of server truth — they are velocity-extrapolated predictions with asymmetric slew rates. Validation probes that assume renders are stale-by-a-constant produce systematic artifacts indistinguishable from false payments. The clean measurements were the timeless ones (pd) plus covariate elimination (warp, arcDev, dR/dL).

## 10. Post-script: the cheat ceiling of the final regime, measured

With the spacetime gate live, the forgery analysis closes quantitatively:

- **Ghost-report forgery is bounded by victim truth, not report slack.** The reachability slack (8-17m for fast victims) looks generous, but the gate independently requires the shell and victim TRUTH to co-locate within 8m at some shared instant. A forged ghost can trigger evaluation, never payment beyond the st budget.
- **The residual cheat margin is ~1-3m of spacetime proximity** beyond honest-hit geometry (honest hits measure st ≤5-7 tail; gate at 8). A cheater firing roughly at a victim can be credited when missing by up to that margin. Pre-gate the timeless arc-tube made the effective margin unlimited (victim crossing the path at any time). The margin exists solely because honest hits need the tail room - it is the measured price of never rejecting a true hit.
- **Birth/forgery of muzzle position**: validated against rewound movement plausibility, measured zero phantom occurrences in prod.
- **Aimbot-class perfection is inherent** and out of scope by design.
- **Victim-side**: damage positions derive from the victim's own true past positions - no client input to forge.

Verdict: the design goal - never reject a non-cheating direct hit, as cheat-proof as possible within that - is measurably achieved: honest band untouched (zero refusals under st 8 across all prod measurement), cheat margin compressed from unlimited-temporal to ~1-3m spacetime.
