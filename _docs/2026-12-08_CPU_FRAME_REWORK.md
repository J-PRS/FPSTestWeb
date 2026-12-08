# 2026-12-08 - CPU Frame Rework: the real bottleneck hunt

## Why this document exists

A full GPU-side performance investigation (Dec 6-8) ended with a decisive
negative result: **the GPU is not the bottleneck and never was.** The frame
is CPU-bound. This document is the evidence chain and the rework plan for
attacking the real cost.

## Part 1 - Evidence chain (all measurements reproducible)

### The dead ends, honestly accounted

| hypothesis | test | result |
|---|---|---|
| triangle count (CDLOD 460k vs ring 195k) | same-scene A/B, `?gpuperf` | no measurable difference |
| depth precision / z-fighting | `?camnear/camfar` knobs | no visual or perf effect (was raster aliasing, fixed via AA) |
| polygonOffset depth ladder | deleted entirely | fixed visual bug, no perf change |
| shadow map raster | `?shadows=off` pinned A/B | **zero delta** - 3.04ms vs 2.8ms, noise |
| fragment shader complexity | `dbgStage` freeze bisect | no delta (test later found invalid - stages compute everything regardless) |
| terrain fill rate | in-session ablation: hide ALL terrain meshes | **0.2ms of 3.5ms** |
| ALL scene content | in-session ablation: hide every mesh/line/point | **4.13ms floor remains of 4.35ms** |

The final row is the key: with literally nothing visible in the scene,
RenderPass still "costs" ~4ms.

### The measurement artifact

`EXT_disjoint_timer_query_webgl2` (which `?gpuperf` uses) measures
**wall-clock elapsed time on the GPU command queue, not busy time**. When
the CPU cannot feed the GPU fast enough, the GPU sits idle *inside* the
measurement window and the idle time is counted as "GPU time". Every
gpuperf number in this project's history is suspect:

- noise floors of 2-15ms that moved with viewpoint and boot luck
- insensitivity to every content ablation
- the one consistent result (opaque terrain 14ms -> 8ms) is now believed
  to be mostly a *pipeline-structure* effect (fewer bubbles in the
  transparent-sort path), not fill rate

Provenance: `_scratch/perf_ablate.ts`, `_scratch/perf_ablate2.ts`,
`_scratch/perf_pinned.ts` - all against `:5400` dev server, headless
Chrome with `--enable-webgl-developer-extensions` on an RTX 3070 Ti box.

### What is still true and worth keeping

1. **Opaque terrain + screen-door dissolve** (shipped): correct engineering
   independent of perf - proper render-pass membership, early-z ordering,
   no back-to-front overdraw dependence. Toggle: `?opaqueterrain=0`.
2. All CDLOD visual bugfixes (cracks, pops, slivers) - they were visual
   correctness work, unaffected by this re-diagnosis.
3. The fill-rate scaling observation (quarter-res drops RenderPass ~63%)
   means *some* GPU work is real - but it's small in absolute terms.

### The actual diagnosis

The frame is **CPU-bound on the main thread**: JS sim, scene graph
traversal, per-object uniform/upload overhead, animation, VFX bookkeeping,
and draw-call dispatch. The GPU idles waiting for work; the timer then
mis-attributes that idle as GPU cost. A beefy GPU shows *worse* numbers
precisely because it drains instantly and waits longer.

## Part 2 - The rework, in phases

### Phase 0 - honest instrumentation (do first, small)

The project already has the right bones: `core/frameBudget.ts` (ms-quota
job scheduler), `core/perfHud.ts`, `loopPerf.ts` (fpsWatchdog, fxJobStats,
auto-quality ladder). What is missing is **CPU-side attribution of the
whole frame**:

1. `performance.now()` brackets around the named frame phases in
   `gameLoop.ts` - sim tick, fxTick, hudTick, render dispatch, shadow tick -
   EMA + worst-case per phase, exposed as `window.__cpuFrame()`.
   Cost: ~30 lines. Note `performance.now()` itself is Spectre-fuzzed to
   ~100us granularity in some configs but that is fine for ms-scale phases.
2. `renderer.info` (draw calls, triangles, textures, programs) sampled
   once per second into the same report - draw-call count is the classic
   three.js CPU killer and we have never measured it in anger.
3. Long-task attribution: `PerformanceObserver` for `longtask` already
   exists in browsers; wire it to count >10ms tasks per second.

Success criterion: a `window.__cpuFrame()` report that sums to the actual
frame time within 20%. Until that exists, all optimization is blind.

### Phase 1 - measurement-driven targets (expected winners)

Ranked by prior probability for a three.js scene of this complexity:

1. **Draw call count / per-object overhead.** The scene census shows a
   swarm of small meshes: species segments (Grub/Snake are N-segment
   instanced but other species may not be), structure plates/shafts,
   wireframe debug overlays, per-node CDLOD terrain meshes (80-200 nodes
   visible = 80-200 draw calls of terrain alone). Each draw call is
   ~10-50us of CPU in the driver plus three.js per-object uniform/matrix
   overhead. 200+ calls is 2-10ms of CPU right there.
   - CDLOD nodes: consider merging same-level nodes into fewer draws, or
     instanced-with-per-instance-uniforms encoding.
   - Debug wireframes (`F1` overlay meshes, collider gizmos) verify they
     are actually invisible-off and not rendered-and-hidden.
2. **VFX bookkeeping per frame** - `updateVfx`, trail batches, particle
   pools: already partially budgeted via FrameBudget; check fxJobStats
   for queues that blow their quota.
3. **Shadow pass CPU cost** - even when GPU-cheap, the shadow pass
   re-traverses the scene graph and re-dispatches every caster draw call
   CPU-side every 2nd frame. This is a CPU cost no gpuperf timer would
   isolate. Motion-gating or a static-caster cache is a *CPU* optimization.
4. **Scene graph traversal overhead** - matrixWorld updates for hundreds
   of objects. Check `matrixAutoUpdate` discipline on static objects
   (structures never move; if they auto-update matrices, that is pure
   waste).

### Phase 2 - structural fixes (only after Phase 0/1 data)

- Batching/instancing audit for repeated small geometry
- Static-object matrix freezing
- Draw-call merge for terrain nodes
- Possibly: OffscreenCanvas + worker rendering (big project, last resort)
- Possibly: WebGPU renderer (halves CPU dispatch cost in benchmarks, but
  a porting project - not before Phase 1 numbers say dispatch dominates)

### Explicitly not pursuing

- GPU micro-optimizations of any kind (proven irrelevant on target hw)
- Further triangle reduction (same)
- Shader complexity reduction (same)
- Reverse-z / depth precision work (was never the issue)

## Verification methodology going forward

1. **Never trust gpuperf pass timers again** for absolute cost - they are
   a pipeline-bubble instrument. They remain valid only for same-session
   relative A/B of GPU-content changes.
2. Frame time truth = wall-clock `requestAnimationFrame` delta statistics
   (median + p95), already available in the fps watchdog.
3. Every optimization PR must cite: the probe script, the scene/mode,
   before/after medians over >= 300 frames, pinned camera.
4. Pinned-scene protocol (from `_scratch/perf_pinned.ts`):
   `?solo=1&map=buttes` + teleport to fixed pose + 4s warmup + 4s window.

## Open questions Phase 0 must answer

- What fraction of a 16ms frame is JS vs idle-vs-real-GPU?
- Draw calls per frame in a busy fight vs quiet exploration?
- Does the shadow pass double the CPU dispatch cost when it fires?
- How much do the CDLOD node meshes cost CPU-side vs the old ring's 4?

## Part 3 - First measurements (same day, probe `_scratch/cpu_probe.ts`)

Phase 0 turned out to already exist: `window.__perf()` (gameLoop.ts,
wired in `wireDebugKeys`) exposes EMA + worst-case ms per frame phase,
budget stats, fxJobStats, draw calls, tris. `window.__renderScan` gives
staged render breakdown. The gap was never instrumentation - it was
that nobody read it on desktop.

### Live gameplay measurement (autopilot, solo/buttes, 1920x1080, settled frames)

| phase | EMA ms | notes |
|---|---|---|
| frame total | 8.8-10.2 | |
| **render** | **4.4-5.0** | CPU dispatch wall time - half the frame |
| fx | 1.5-2.0 | vfx is 1.3-1.9 of it; max:vfx worst-item spike 15ms |
| bots | 1.1-1.3 | autopilot swarm brains |
| playerSim+player | 0.8 | |
| proj+balls+markers | ~1.0 | |
| gpu timer | 5.0-5.4 | ~= render wall time - pipeline-bubble artifact confirmed numerically |
| draws | 240-251 | renderer.info.render.calls |
| tris | 470-520k | |

### Confirmed conclusions

1. **The render phase is CPU dispatch, not GPU work.** The gpuperf timer
   reads the same value as the render phase wall time because the GPU
   drains each draw before the CPU submits the next - idle inside the
   timer window. QED the artifact, numerically.
2. **~240 draw calls at ~20us/call is the largest single cost.** Complex
   ShaderMaterials with dozens of uniforms cost CPU per dispatch.
3. **CDLOD made draw calls worse, honest note:** the ring clipmap drew
   terrain in 4-8 calls; CDLOD draws 80-200 visible node meshes - terrain
   is plausibly a third of all draw calls. The triangle-count savings
   were never the cost; the draw calls are. (Visual bugfixes stand -
   this is about the render topology, not the LOD math.)
4.fxdecay budget queue runs 9 items/frame - healthy, no backlog.

### Revised lever ranking (data-driven now)

1. **Terrain draw-call diet** - merge/instance CDLOD nodes sharing the
   base material; potential ~2ms CPU per frame. Design sketch: one
   instanced draw per level with per-instance uniforms in a texture/
   instanced attributes, or merge static node geometry since positions
   are grid-fixed and displacement is vertex-shader.
2. **VFX bookkeeping** - the max:vfx 15ms worst-item spike is a hitch
   source independent of EMA; find the item.
3. **Bot brain stagger** - 1.2ms EMA for the swarm.
4. Shadow pass CPU dispatch - still unmeasured separately; use
   __renderScan's staged breakdown (+shadow stage) next.

### Next actions (fresh session)

1. Commit the uncommitted batch (CDLOD + opaque terrain + these docs).
2. `__renderScan()` probe for per-stage calls/tris breakdown.
3. Pilot terrain draw merging; measure with __perf before/after,
   pinned scene, >= 300 frames.
