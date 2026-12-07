# Anabatic — Next Things To Do (full report)

Written 2026-12-07, after the compile-storm rounds. Everything here is either measured fact or explicitly labeled hypothesis. Ordered by value within each section.

---

## 1. Compile storm (the active painpoint — closest to done)

The boot-warm system was structurally broken in four independent ways, all fixed and deployed this session: programs churned out on material dispose (pinning fixed it), validation rendered to screen instead of the HDR pipeline target (renderValidation fixed it), the shadow pass never ran during validation (needsUpdate arming fixed it), rigs validated in a zero-light scratch context (second render at parked rigs fixed it). Measured result: post-veil new-program compiles dropped from 6-8 per session to 2, and the whole rig family (the brute entering view) no longer compiles live.

### 1.1 FIRST: extract the warm cluster out of gameLoop.ts — BLOCKS EVERYTHING ELSE

gameLoop.ts is pinned at 1300 lines in sizeWatch (+15% allowance, effective ceiling 1494 due to float flooring) and currently sits at 1492-1499. Every further warm-system addition now costs comment-compression surgery, and one gate violation already escaped to master (fixed). This is pure friction on every iteration.

The extraction is mechanical, ~30-60 minutes:
- Move `kickModelWarm`, `warmCombatFx`, `validateWarmPrograms`, `maybeWarmShaders`, `rewarmTick` (~lines 915-1100) into `client/src/game/gameWarm.ts`.
- `GameLoopDeps`/`LoopState` import type-only from gameLoop — type circularity is erased at runtime, no problem.
- Runtime imports (Explosion, WEAPON_CONFIGS, projectileVisuals, spawnWarmTransients, pinMaterials, renderValidation, pendingHeavy, warmRig, PlayerModel) have no cycle back into gameLoop.
- gameLoop keeps a single import of `maybeWarmShaders`.

### 1.2 Impact-disc warm (written once, reverted only for the ceiling — trivial after extraction)

The 2 surviving post-veil compiles are named: white `CircleGeometry(0.5, 8)` impact-flash discs and spark buckets (`effects.ts` sharedDiscGeo, blending variants b1/b2). They compile on the first hit of the first fight. Fix: one `deps.lazyEffects().spawnImpact(_prewarmPos, vel)` in validateWarmPrograms. The instanced buckets persist for session life, so one spawn warms permanently — no pinning needed.

### 1.3 Numeric ShaderMaterials "37:"/"5:" — last unidentified family

Programs named by index rather than material type appear in every post-veil batch. These are custom ShaderMaterials somewhere in the effects/weapon space. Unlock: patch the material base class in the harness page before boot to capture constructor stacks, or grep for ShaderMaterial constructions and name them. After identification they're a warm-coverage entry like everything else.

### 1.4 Depth-at-0.3s residual — verify whether truly dead

The depth batch still appears in the pacing line at 0.3s post-veil in the latest runs, but no longer in the net-new diff — meaning either it churns (compile+release inside the window) or the live rig depth variant differs from the bake rig in some key dimension (morph targets, bone texture sizing). Next probe: compare FULL depth cacheKeys pre-veil vs the post-veil compile (progdiff already prints divergence positions) — the differing field names the missing variant dimension directly.

### 1.5 Hitch magnitude: repeated-run medians

Single-run progdiff hitch magnitudes are noise (210-490ms across identical configs). Before claiming any millisecond improvement — or for the final verification that the storm is dead — need n>=3 runs per config with median comparison. The honest signal so far (compile COUNT dropping 3-4x) is solid; the felt smoothness claim awaits this measurement.

---

## 2. Hit validation — CLOSED except judgment calls only JP can settle

The wide-hit arc is done and verified: spacetime gate absolute (zero refusals under st 8 in production), victim-side structurally honest by construction, sweeps test rendered positions, regression tests pin every layer. Fleet healthy under continuous autopilot soak.

### 2.1 NEEDS JP: one playtest round (the only unmeasured input left)

Two questions only human eyes answer:
- Did any hit you **saw connect** fail to register? (If yes: gate too tight — loosens to st 10 in minutes.)
- Did damage still pop on shots that **visibly missed**? (If no: the phantom class is confirmed dead.)

The separation margin is real but thin: honest band st 5.2-8.0, phantom floor 8.7 — only ~0.7m. The current threshold (8) is measurably correct but has little slack either way, which is why the feel test matters.

### 2.2 NEEDS JP: victim-lead aggression decision

Victim renders sit ~0.94m behind live truth on average (wiregap), zero leading. The asymmetry principle says trailing errors correct invisibly forward, so there is deliberate room to lead harder. This is now THE hit-quality lever since sweeps test renders. It's a feel decision: more aggressive lead = truer targets but risk of overshoot artifacts.

### 2.3 Borderline-tail decomposition (only if JP reports feel issues)

6-7% of painted hits void — analysis says the borderline tail (st 8.7-12, where render error and reconstruction error compound past threshold) plus shells dying before adjudication. Not actionable without a human report.

### 2.4 Low-priority open threads (documented, not urgent)

- Clock skew on the autopilot's link collapses its lag windows to floor constantly — absorbed downstream, harmless in practice, but if a real player's logs show it, birth misaging follows.
- Attribution chain (shot id end-to-end) fully traced — protocol complete, but paints are structurally rare by physics, so per-shell attribution can never carry validation. Dead-end documented; spacetime gate is permanently the validation layer.

---

## 3. Performance beyond compile storm

### 3.1 NEEDS JP: one Alt+Q paste from real hardware

All VM measurements are software-rendered or harness-bound. One paste during a real firefight gives: frame-cost breakdown, whether anything besides compile hitches matters on real hardware. This is the cheapest high-value input available — one keystroke.

### 3.2 Server cost constraint: VERIFIED CHEAP

Fleet CPU 7-16% per worker under continuous autopilot combat with spacetime scans running. The dirt-cheap-hosting constraint holds. No action needed.

---

## 4. Architectural upheaval candidates (the ledger)

Measured this session: the tight claim validation (cheat margin compressed to ~1-3m spacetime, zero honest casualties) **weakens C5's security argument** for killing the claim layer — validated claims provably can be tight. The maintenance arguments (lane-drift bug class, authority asymmetry) stand untouched. Note: all measurement infrastructure built this arc (lockstep replay, spacetime scan, wiregap/trajDiv probes) is exactly the harness a C5 pilot would need either way — nothing wasted.

### 4.1 Deployable-settle physics mirror

The explicitly queued next upheaval item: extend the shared-sim mirror pattern (already landed for ball bounces/flag tosses per the ledger) to deployable settles. Requires a dedicated window — not autonomous-safe mid-loop.

---

## 5. Tooling/infrastructure improvements worth doing

- **Repeated-run harness mode** for progdiff (median-of-n) — turns every future measurement from noise into signal.
- **Constructor-stack capture for ShaderMaterials** — kills the last anonymous program family.
- **progdiff depth-key full-print** — already partially built, finish the field-diff comparison.

---

## Suggested order of execution

1. gameWarm.ts extraction (unblocks everything, pure friction removal)
2. Impact-disc warm + numeric ShaderMaterial identification (closes compile storm to zero or near-zero)
3. Repeated-run median harness + final storm verification with ms numbers
4. JP playtest round → gate threshold + lead aggression calibration
5. JP Alt+Q paste → next perf target identification
6. Deployable-settle mirror (dedicated window)

Items 1-3 are autonomous-safe and queued in memory with exact implementation details. Items 4-5 need one round/one paste from JP. Item 6 needs a dedicated session.

## Addendum 2026-12-07 06:30 — compile storm measured endgame

Shipped since the report (10839f94, live): blast-light pool (kills the add/remove
light-count recompile engine — every lit material recompiled twice per blast before),
weapon-catalog warm, blast-light pool test, progmedian harness (3-run medians —
single runs are noise, veil coverage itself varies 96-127).

Median verdict: one stable ~930ms frame at first combat, +45 programs in a single
frame. Mechanism fully named: three.quarks bakes behavior-node parameters into
generated shader code, so each distinct effect spec compiles a distinct program,
and first combat draws dozens of kinds simultaneously. Pinned scene materials
can't reach quarks' internal system materials; freelist pooling means the
compile cost is per-kind-first-use, recurring as systems starve-reap.

Fix paths in preference order (next painpoint, focused pass):
1. Warm combat kinds behind the veil by spawning real weapon-impact vfx at the
   pile — fragile: kinds are parameter-quantized, near-misses miss. Needs a
   spec-canonicalization pass first (round combat impact specs to few buckets)
   to be reliable — which itself reduces kind count, a partial win alone.
2. Pin quarks system materials at creation in vfxRuntime — kills re-churn after
   starve-reap, doesn't touch first-compile.
3. compileAsync-style spreading — no single mega-hitch, same total work.
4. Upstream-ish: behavior params as uniforms instead of baked literals — kills
   the class, real library surgery.

## Addendum 2 — compile storm measured resolution (2026-12-07 08:00)

3-run median worst first-combat hitch: **~930ms before → ~250ms after** (~3.7x).
Shipped across the day: blast-light pool (scene-birth init), permanent pin sweep,
weapon-catalog warm, castShadow on validation rigs, shadow-pass arming, HDR-target
validation, real-light-context second pass, gameWarm extraction, full compile
attribution harness, median harness. All deployed.

Residual (~200ms onset batch): first-compile of combat content that pinning cannot
cover - needs exact-spec warm coverage, diminishing returns. Depth batch at 0.2s
survives the castShadow fix; next suspects in memory. The storm is no longer the
dominant client perf defect by measurement; remaining items are grind, not mystery.

## Addendum 3 - windowed perf attribution (live prod measurement)

The fxJob spikes row never reset its maxes - one-time boot events fossilized as fake recurring costs (fixed, deployed). Honest windowed data over 5min of live combat: no big criminal remains. render+gpu dominate steady frame cost; vfx spikes 2.6-4.5ms are the consistent second offender; remotes/mixer aggregation occasionally pushes worst frames to 17-18ms (one dropped frame at 60Hz). Remaining levers ranked: (1) vfx runtime internals - pure cost, (2) render/gpu cost - quality tradeoffs (JP's call), (3) distant-mixer rate already LOD'd.

## Addendum 4 - boot time-to-playable profile (prod, real hardware)

Direct room join, cache bypassed: veil release (playable) at ~7.8s. Timeline: heightmap 0.5s, veil probed 0.9s, loop first frame 1.2s, terrain warm 2.2s, player model loaded 2.3s, **shaderWarm 2.3s → 6.7s (4.4s - over half the boot)**, veil dropped 6.9s, released 7.8s.

The 4.4s is serial first-draw pipeline validation of ~130 programs (~34ms each on ANGLE/D3D). compileAsync was already replaced by the pin sweep for correctness (colorspace variants), so the cost is inherent serial validation - BUT two structural wins exist:

1. **Overlap the dead 2.3s**: the pre-warm phase is network/asset waits with an idle CPU/GPU. Non-model warm content (weapons, explosions, damage numbers - all procedural) could validate from t≈0.5s in parallel with the waits. Only rig validation needs the models. Potential: boot ~7.8s → ~5.5s. Split validateWarmPrograms into phase A (procedural, early) + phase B (rigs, post-load). Regression risk on the most carefully-tuned system - wants a focused window with the progdiff harness as the gate.
2. **Program-count reduction**: 130 programs is the multiplier. Quarks batch variants, per-weapon shells, per-class rigs - each dedupe cuts boot linearly.

For the Chromebook/mirror crowd (P3 distribution) this number is probably 15-30s - the audit names first-load weight as the retention decider. This is now the top measured retention lever in the client.
