# Deep three.js Optimization Research — 2026-12-08

Question: what further optimization is available in a live-game scenario
WITHOUT shrinking content or sacrificing visuals, given the measured profile
(program machinery ~4.5%, bufferSubData 2.7%, matrix math ~2.5%, draws
160-230 in heavy prod combat)? Sources: three.js r184 source inspection,
measured community benchmarks (3d-asset.com r180 instancing bake-off,
BatchedMesh PR #27202 perf tables, zubin.dev production postmortem),
three.js issue/PR history (#22530 cache-key 20% CPU report, #14025 uniform
caching, #26397 program-sort experiment), occlusion-culling literature.

## Verdicts on techniques, ranked by fit to our measured profile

### 1. BatchedMesh — the big applicable win (NOT yet used)

What it is: r150+ primitive that renders MANY DIFFERENT geometries sharing
ONE material in a single multi-draw call (`WEBGL_multi_draw`), with
per-instance matrices in a texture, per-instance frustum culling and
optional per-instance sorting. Exactly the shape of our remaining draw-count
problem: dozens of keyed pools each drawing 1-5 instances of a different
silhouette.

Measured community data (RTX 4060 laptop, 1600×900, r180, 10k objects):

| method | draws | JS cost inside render() |
|---|---|---|
| loose meshes | 9555 | 21ms |
| InstancedMesh per-shape | 21 | 0.08ms |
| merged statics | 2 | 0.05ms |
| BatchedMesh sorted+culled | 2 | 2.4ms |
| BatchedMesh unsorted | 2 | 0.57ms |
| BatchedMesh unsorted+unculled | 2 | ~0ms |

Critical scaling read: the per-frame cost is a JS loop over instance COUNT.
At 10k instances it dominates; at our scale (100-400 live drop/deploy
instances) it is 20-80µs — versus the 30-50 draws it eliminates at roughly
10-15µs of program/state machinery each (300-700µs). Net win, and it gets
better the busier the match. PR #27202 confirms: with sortObjects AND
perObjectFrustumCulled both off, regeneration cost is ~0.6ms at 20k objects —
30µs at ours.

Where it fits us precisely:
- **Drop/pickup keyed pools**: today ~25 shapes × body+accent pools + beam +
  glow ≈ up to 50 draws when many shapes are live. Consolidated: body batch
  (1 draw) + accent batch (1) + beam (1) + glow (1) = 4 flat. Constraint
  check passes: bodies can share one MeshStandardMaterial because per-kind
  base colors can move into instanceColor (multiplies diffuse identically —
  pixel-identical output); accents are already white+instanceColor; beams
  already single-material additive.
- **Deployable part pools**: same consolidation per material family.
- **Per-instance frustum culling is native** — this rescues the idea that
  was falsified at whole-pool level (spread too wide for one sphere): the
  batch culls EACH instance against the frustum in the JS pass, so
  off-screen drops cost nothing GPU-side and near-nothing CPU-side.

Caveats that matter:
- All geometries in one batch must share attribute layout (itemSize +
  normalized + index usage). Our primitives are standard
  position/normal/uv — must normalize indexed-ness (toNonIndexed or all
  indexed) at registration time.
- sortObjects must be OFF for opaque content — it's the expensive part and
  buys nothing for opaque; beams are additive (order-independent) so no
  batch needs sorting.
- Fixed ceilings: maxInstances/maxVertex/maxIndex sized at creation — use
  measured peaks ×2.
- MultiDraw degrades beyond ~100k instances — irrelevant at our scale.

### 2. Program machinery — inherent, confirmed, no override exists

The r184 render path recomputes getParameters + getProgramCacheKey per
render-item per frame, by design. The 2021 issue measured 20% of total CPU
in one project; the upstream optimization (#22960) shaved constant factors
but the per-draw structure remains. #26397's program-sort experiment was
closed with a crucial finding: beyond a few hundred objects, render cost is
dominated by object-property lookups and CPU cache misses, NOT program
switching. Conclusion: no trick makes per-draw machinery cheaper — only
fewer render items. This validates BatchedMesh consolidation as THE lever
rather than any uniform/state micro-optimization.

### 3. Uniform upload caching — already upstream, no headroom

WebGLUniforms caching (since 2018) dedupes single uniforms within one
program run. Mugen87's own caveat: cross-object caching can't hit when
objects alternate matrices — the fix is instancing/merging, which we
already do. No headroom.

### 4. Occlusion culling — not worth it at our scale

HZB depth-pyramid occlusion: the pyramid build itself costs; literature
says it pays off only with 500+ occlusion candidates and heavy geometry.
Hardware occlusion queries: CPU dispatch cost "surprisingly large", results
arrive 2-3 frames late, needs double-render or bbox proxies. Our scene is
open terrain with few true occluders — skip. Depth pre-pass is interesting
only if overdraw-bound; our GPU cost at potato settings is already small.

### 5. Matrix/scene-graph discipline — we already exceed common practice

Upstream PR #28534 (matrixNeedsUpdate dirty-tracking) died unmerged, so
three.js still recomputes matrices unconditionally — but our pools are
matrixWorldAutoUpdate=false with instance-matrix writes, the warm catalog
is frozen, and structures are merged. Nothing left here.

### 6. WebGPU renderer — not yet

TSL/WebGPU path would eventually change the cost structure (static-object
flag, better bind model) but WebGPURenderer's feature parity + browser
coverage in 2026 still makes it a lateral move for a production game, and
our bottleneck is draw-call count, which WebGPU doesn't fix by itself.

## Recommended action

One item: **consolidate the drop/pickup rendering onto BatchedMesh**
(body batch + accent batch), keeping the shared beam pool and glow batch
as-is. Expected: up to ~45 draws eliminated in drop-heavy matches,
per-instance frustum culling restored for free, pixel-identical output.
Pilot-shaped, measurable by draw count + frame EMA on prod composition,
rollback = one file. This is the last structural draw-count reduction
available without touching content or visuals.
