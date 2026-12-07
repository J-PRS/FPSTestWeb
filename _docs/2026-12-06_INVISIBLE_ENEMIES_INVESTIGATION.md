# 2026-12-06 - Invisible enemy bots: investigation state

## Symptom

Live prod session (room headhunt-1, wss://play.jprice.app:8443, user log
20:49): roughly half the enemy bot roster invisible - **HUD markers
present, mesh absent, still hittable** (server-side validation does not
care about client render state, so "hittable" is expected for any
client-render cause). `remotes: 11 rendered / 11 known` in the same dump
- the client believes every shell is fine. User clarification: "literally
mesh invisible" - the `visible` flag itself, or a state equivalent.

Session shape at the time: alt-tabbed ~7s into boot (hidden 6.2s), wake
reseat dropped 7 remote shells, full-roster rejoin landed inside the
post-veil shader-compile storm (hitches up to 6300ms, +41 programs).

## Ruled out, with evidence

| Theory | Evidence against |
|---|---|
| Model-build failure (commit 7fdeac45's retry target) | Zero build errors in the user log - the retry can't fire because nothing throws; and the session already ran that fix |
| Renderer frustum culling of skinned meshes (classic three.js bug class, `frustumCulled=false` folklore) | `_scratch` culprobe measurement: `atlas-body` culling spheres are radius 4.7-5.6m (bind sphere + 2.5 anim pad) centered <=0.5m from the entity on every bot - a sphere that fat and centered cannot cull a body you are looking at |
| Skeleton/bone divergence (body renders where bones are, not where the entity is) | boneprobe measurement: rootD 0-0.6m, midD 1.2-1.8m (normal chest offset) on all 10 sampled bots, `bindMode: attached` - bones track entity positions exactly |
| ATLAS_BLACK reading as invisible | `ATLAS_BLACK = true` is deliberate hardcoded art direction (black silhouette bodies + rim); user knows the look |
| Corpse-shrink stuck at scale 0 | probe baseline grpScale 1.25/1.52 healthy on all bots; and `setScale` no-ops for class bodies so the shrink never even applies to them |
| Death-state stuck (shell thinks dead, wire says alive) | user dump: no `scale=` rows - no shell had isDead set |
| Networking/roster loss | markers live = intel feed fine; wire positions fresh in dump (renderDelta small) |

## The visibility ownership map (where a stuck `visible=false` must come from)

All mesh visibility on remotes is owned by `client/src/entities/remoteVis.ts`
- edge-triggered gates:

- `hideRemote/showRemote` - group `visible` writes; showRemote refuses when isDead
- `setFrustumVis` - offscreen rigs are DETACHED from the scene (`setSceneDetached`), re-add gated on `!cloakHidden && !isDead`
- `setCloakVis/setCloakGhost/setStaleVis` - cloak bit from wire status, stale feed, friendly-ghost shimmer
- `shootReveal/tickGhostF` - fire-reveal shimmer window; expiry re-hides if `cloakHidden || isDead`

The critical structural weaknesses found (not yet proven as THE cause):

1. **`PlayerModel.setVisible` silently drops writes when the GLB is still
   loading** (`if (this.model)` guard, no pending state). Any gate write
   during the multi-second load window (compile-storm stretched) evaporates.
2. **`finishModelLoad` (RemotePlayer.ts:176) reasserts ghost, corpse
   scale, collider - but NEVER reasserts `visible` or the scene-detach
   state against the gates.** A fresh model lands `visible=true` by
   default. So load-time races mostly fail toward VISIBLE - which means
   the stuck-invisible state must be a write that LANDED on a loaded
   model whose restore edge never fired.
3. **All gates are edge-triggered on their flag** (`if (hidden ===
   p.cloakHidden) return`). If the write target (the model) is replaced
   mid-flight (setClass rebuild, reseat purge+recreate) or a write is
   dropped per (1), the flag and the visual state diverge - and the
   gate never fires again because the flag already "matches".
4. `setCloakVis(hidden)` with `revealT > 0 && !loaded` falls through to
   `hideRemote` - ordering-dependent shimmer/reveal interactions around
   the load window are the least-invariant-protected corner of the system.

## Probe program run this session (all `_scratch`/`_tools/devin_scratch`)

- `liveprobe.ts` v1/v2/v3 - puppeteer against PROD, periodic 6-7s hide/wake
  reseat cycles replicating the user's session, full gate+chain census per
  remote per sample. Result: **no stuck state reproduced in ~15 reseat
  cycles** - all gates consistent in fresh sessions. Missing ingredients
  possibly: local death/spectate camera detachment, longer soak, exact
  boot-time compile-storm load stretching.
- `culprobe.ts` - culling sphere measurement (table above)
- `boneprobe.ts` - bone-vs-entity divergence measurement (table above)

## The capture instrument (decisive next step)

`diagDump.ts` now carries `visDigest` per roster row (commit 3d884380):
`vis=g<grpVis>/in<inScene>/det<detached>/ch<chainHidden>/mh<meshHidden>of<N>/sc<scale>`.
One Alt+Q paste from a session where the bug is live names the exact
stuck node and gate. **If you see invisible enemies again, hit Alt+Q and
paste - that single dump ends the hunt.**

## Honest status

Unfixed, root cause not yet proven. The strongest untested hypothesis:
a write-dropped-during-load + edge-triggered-gate interaction around the
reseat rejoin storm (weaknesses 1-3 above). A defensive structural fix
(fold visibility into finishModelLoad's reassert tail, driven by the
current gate flags rather than edge memory) would retire the entire
class regardless of which specific sequence fires - but per project
discipline it should land with the capture proof, not blind.

## Secondary finding while measuring

Mid-session roster rejoin compiles +41 programs post-veil (user log) -
the boot-time warm validation (`validateWarmPrograms`) only covers boot.
Mid-session reseat hitches are a separate unfixed storm surface; see
memory/corrections 2026-11-28 + 2026-12-05 entries on first-use program
validation. `_tools/e2e/_progdiff.ts` exists to attribute post-veil
compile batches.

## 2026-12-07 - structural fix shipped

The defensive fix the doc deferred landed: `reassertVis` (remoteVis.ts) -
level-triggered reassertion of every visibility state from the gate flags,
called at the tail of `finishModelLoad`. Writes dropped during the GLB load
window no longer matter: whatever the edges missed, the load tail rederives
from the flags themselves. Playback suppression (`setPlaybackVisHide`) keeps
demo-replay hides authoritative so reassert can't resurrect bodies inside a
clip. Regression test: remoteVisReassert.test.ts (5 tests: live/cloaked/
revealed/dead/frustum end states). The remaining unproven-cause caveat
stands - this retires the CLASS structurally rather than convicting one
sequence; if invisibles ever recur now, the cause is outside the gate-flag
system entirely and visDigest will show a NEW signature.

## 2026-12-07 - compile-storm attribution refresh (the secondary finding, measured fresh)

_progdiff on GPU hardware (RTX 3070 Ti): post-veil hitches 313/261/105ms in
the first second, attributed to +17/+9/+2 program batches. Batch fragments:
many basic:onBeforeCompile variants, depth: variants, lambert variants -
physicals already covered by the scratch-scene warm. Hypotheses ranked:
(1) first-combat projectile/tracer/beam material variants (warmProjs covers
some, evidence suggests not all - the batches land exactly when first shots
fire); (2) depth+skinning shadow variants (warmRig clones never draw, and the
pool is async-empty at validation time anyway); (3) basic-material feature
combinations from simple world meshes (264 use sites - enumeration is
whack-a-mole, prefer variant-driven warming or budget-chunked validation).
Structural facts for the fix pass: validateWarmPrograms renders only the main
scene; compileAsync does NOT validate (first-draw does, corrections 2026-12-05);
the fix-loop is: change warm set, rerun E2E_GPU=1 bun _tools/e2e/_progdiff.ts,
read the BootWarmup pacing line. Software-rendered browsers amplify the storm
to minutes-scale (persistent chrome instance wedged 10+min joining full combat
room; empty room 18s) - the E2E harness browser has real GPU.

## 2026-12-07 - shadow-depth validation pass shipped (partial win)

Fix attempt 1: baked rigs now park on the warm pile inside the main scene for
the validation render, so its shadow pass validates depth+skinning behind the
veil (scratch scene has no sun). Measured (progdiff, same harness/seed):
worst hitch 313->210ms, batches +17/+9/+2 -> +13/+8/+2. REAL but PARTIAL -
a depth: variant still compiles at 0.3s post-veil. Open suspects for the
residual: (a) pile not actually inside the light-space ortho box at this sun
angle (position is light-dependent, ±130 box is small); (b) depth variant
differences (morphtargets/texture combos) between baked rigs and live ones;
(c) st.warmModels empty at validation time if the GLB loads resolve after
warmup() - ordering never verified; (d) depth batch not rigs at all but
terrain/creature/interior depth variants first entering the shadow pass.
Next discriminator: log parked.length + sun angle in the harness, or widen
the park placement into the light frustum by construction (place along the
sun-target axis rather than the fixed pile).

## 2026-12-07 addendum - measurement noise caveat + residual state

Second iteration (park at sun target instead of pile - guarantees ortho box
coverage): worst hitch 243ms vs 210 first try vs 313 baseline. Run-to-run
variance is large enough that small-sample comparisons are noise - the
"improvement" is unproven, not just partial. The depth batch compiles at
0.2s post-veil in EVERY run regardless of rig parking, which weakens the
rig-depth hypothesis itself: whatever compiles is either not the player
rigs, or the validation render's shadow pass doesn't validate the variant
live content uses (variant feature mismatch), or the shadow pass doesn't
run in that render at all. The change is kept (harmless, theoretically
sound, boot-only) but the painpoint is OPEN. The real unlock is object-level
compile attribution - cacheKeys don't name their owning object; instrument
renderer.info.programs diffs against scene-graph state or patch
WebGLProgram to capture a creation stack behind a debug flag.

## 2026-12-07 bisect - shadows-off isolates depth, exposes the real dominant

?shadows=off run: depth batch VANISHES (confirms shadow-pass depth material)
but worst hitches persist (226/191/104ms) driven by the +17/+8/+1 batches of
basic/lambert and numeric-named ("37:", "5:") programs. RANKING CORRECTED:
the dominant compile cost is basic-material variants firing at first combat
(~0.5s), not depth. Projectile ribbons are already in the warm set, so the
gap is the firing-transient effects the static warm doesn't produce: trails
in motion, muzzle flashes, beams, impact frames. Numeric-named programs are
unidentified ShaderMaterials - the object-level attribution unlock stands.
Next bisect steps cheap: fire-one-of-each-weapon underground during validation
(structural warm extension), or harness variants with weapons individually
pin-disabled to name the worst contributor families.

## 2026-12-07 static confirmation - the unwarmed firing-transient families

grep confirms ZERO warm coverage for: lightningBeam.ts, beamBuild.ts,
swingTrails.ts, ballTrails.ts, muzzle flash (glowTexture.ts getMuzzleFlashTexture)
- the exact effect families that instantiate on first shots, matching the
+17 basic batch timing. Fix-pass shopping list: instantiate one of each at
the warm pile during warmCombatFx, each needs its constructor signature
research (per-frame beams need a spawn+update+dispose cycle, not just a
build). Projectile-attached ribbons ARE already warmed (v.ribbons in
warmProjs) - standalone trail families are not.

## 2026-12-07 late: compile-release churn exposed - the deep disease

Object-level attribution landed in _progdiff.ts (rAF watcher diffs programs per
frame, same-frame scene walk names owning materials by type/color/blending/
geometry signature). First convictions:

1. **depth+skinning and physical variants owned by atlas-body in brute** - the
   first remote rig entering view compiles them live. Root cause: warm-model
   loads passed veil:false (amortized, never held pendingHeavy), validation
   fired before rigs existed, parked list empty. FIXED: gated m.load() - flat
   bake behind the veil (24e59a5d).
2. **Compile-release churn (the deep disease)**: big compile hitches yet ZERO
   net new programs 12s post-veil. three.js releases a program when its last
   material disposes - every warm instance disposal UNDID the warm, and live
   transients recompiled the same variants repeatedly. Warming was structurally
   futile before pinning. FIXED: pinMaterials neuters material.dispose on
   everything the validation render drew (eee62534). Verified mechanically:
   compiled programs now persist (3 net vs 0).
3. **Residual coverage gaps** (pinning preserves compiles but cannot warm what
   coverage misses): the 0.3s depth+lambert+"5"+basic batch persists in every
   run (~210-250ms); green-cyan 1140-vert ribbons + additive sprites (c33ffaa/
   c22cc88, beam-tint family) compile at 1-3s; numeric ShaderMaterials "37:"/"5:"
   still unidentified. Next iteration: extend warm coverage to those families
   using the attribution signatures, then repeated-run medians.

Measurement discipline: single-run hitch magnitude is noise (210-490ms across
identical configs); reliable signals are veil-drop program count, net program
diff, and batch composition.
