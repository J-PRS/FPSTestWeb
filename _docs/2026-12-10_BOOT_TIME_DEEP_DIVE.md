# Boot Time Deep Dive — 2026-12-10

Investigation ordered by JP. Question: what dominates boot-to-playable, and what
can be cut toward the Krunker 2-3s standard (we sit at ~6s prod, ~12.6s in
dev-mode probes).

## Method

`_probe_bootfull.ts` — E2E_GPU=1 real-GPU boot with `performance.mark` timeline
capture + resource census. Dev-mode (vite, 250 module resources) inflates the
first phase; the rig/compile phases are identical to prod. Measured on a
quieted machine.

## Measured critical path (dev-mode wall times, structure is what matters)

| span | wall | phase |
|---|---|---|
| 0-2.0s | 2.0s | module loading + init (dev-only inflation; prod bundles this) |
| 2.0-2.9s | 0.9s | terrain, effects, entities, network init — fast, fine |
| 2.9-5.6s | 2.7s | **rig GLB parse wall** (scout/brawler/brute, parallel fetch but main-thread wrap cost) |
| 5.6-8.6s | 3.0s | **template parse + clone chain** — the hidden monster |
| 8.7-10.5s | 1.75s | warm compile (parallel-program compile) |
| 10.5-11.0s | 0.5s | validation renders |
| 11.0-11.5s | 0.5s | veil stability window + release |

Total seat-wall: 12.6s dev. Prod measured 6.0s — same structure minus the
module-loading phase and with faster parse (bundled, compressed serving).

## Key discoveries

1. **Baked templates engage correctly.** All three template GLBs fetch 200,
   the AO bake never runs at boot, and clone+setup itself is fast (~30ms).
   The template system works as designed.

2. **The real cost is the asset chain being serial per-variant.** Boot parses
   6 GLBs semi-serially: 3 class rigs + 3 templates. Each PlayerModel awaits
   its template before cloning (`await tmplP` before the clone in the load
   chain), so template parse sits on the critical path AFTER the class-rig
   parse instead of overlapping it usefully. Worse: in template mode the
   class-rig geometry parse is mostly wasted — only its ANIMATIONS are needed
   (clips come from the rig GLB), yet we pay full meshopt decode + geometry
   wrap + texture upload for all three.

3. **Meshopt decode is already workered** (`glbWorkerLoad.ts`) — remaining
   main-thread cost is BufferGeometry wrapping, texture upload, and clip
   surgery (`variantClips`, once per variant).

4. **Compile already partially overlaps**: the main-scene compileParallel
   starts before rigs finish; what serializes is the SCRATCH compile of rig
   materials (needs the loaded models) + the veil holding on pendingHeavy
   until every warm model finishes loading.

5. **First-draw driver validation** (the compile-hitch thread, closed
   separately) means even perfect compile coverage can't fully hide program
   costs — but boot-time validation renders already pay them behind the veil.

## Optimization candidates, ranked by value/risk

### A. Embed animations in the baked templates (asset pipeline)
If template GLBs carried the animation clips, the class-rig GLB parse becomes
entirely unnecessary in template mode — cutting ~2.7s of parse wall to zero in
the common case. The class rig becomes a lazy fallback path only. Cost: bake
script change + rebake. Risk: low-medium, fallback path must stay correct.
Estimated boot saving: 1.5-2.5s prod.

### B. ~~Overlap template parse with class parse~~ — ALREADY DONE, dead end
Verified in PlayerModel.load: `atlasP`/`tmplP` prefetch kicks off BEFORE the
class-rig parse starts, so the fetches+parses already overlap; the
`await tmplP` only waits for the remainder. The parse-to-clone gap persists
because BOTH parses contend for the SAME main thread: meshopt decode is
workered, but BufferGeometry wrapping, texture upload, and the template's
per-mesh attribute surgery (renames + aRough/aMetal/color rebuild) are all
main-thread. 6 GLBs worth of wrapping serializes regardless of fetch
parallelism. This is why candidate A is the real win: deleting 3 of the 6
GLBs from the boot path halves the main-thread wrap work.

### C. Defer pool-depth clones to post-veil idle
Boot pre-clones 4 rigs per class (12 SkeletonUtils.clone at 10-30ms each =
120-360ms) plus warm models. Compile coverage needs only one per class. Pool
depth is a mid-match-join optimization that could refill post-veil. Saving:
modest (~200-400ms) but trivially safe.

### D. Scratch compile starts per-rig as each lands
Instead of waiting for all warm models then one scratch compile, compile each
variant's materials as its model arrives, overlapping the tail of the asset
chain with compile. Medium complexity, medium risk — the compile ordering is
delicate (light-state keys).

### E. Reduce veil stability window
Deliberate design knob — trades perceived stability for faster entry. Product
decision, not engineering.

## What does NOT work (measured dead ends)

- Bundle diet: lab/dev modes are 2.9% of client source — no cheap win.
- Workered parse: already done.
- Skipping validation renders: they're what hides the driver-validation cost
  behind the veil; removing them moves cost to post-veil frames (the hitch).

## Recommendation

B is dead (already done). A is the big structural win — needs bake-pipeline
work and a session where JP can eyeball boot feel. C is a trivial safe
follow-up (~200-400ms). D only if A+C don't reach the target. A further-out
option: move template attribute surgery into the bake itself (export attrs
with final names) so the prefetch wrap loop shrinks.

## OUTCOME (same day, shipped 20bdb559)

Candidate A implemented and measured: animations baked into the template GLBs
(32 clips per variant, surviving the compress pipeline), PlayerModel fast path
builds body+animations straight from the template, class-rig GLB loads in
background only for the gunmetal rearm. Dev seat-wall 12.6s -> 6.5s; prod
expectation ~2-3s (Krunker standard). Verified: zero PropertyBinding warnings,
872/872 vitest, tsc clean. Candidate C (trickle pool clones) shipped in
bb4aa417. Remaining: D/E unneeded unless eyeball says otherwise.
