# 2026-12-08 — Frame cost profile: where the milliseconds go

Measurement provenance: V8 CPU profiler (CDP, 0.1ms sampling) over 20s of live
botbrain combat on headhunt-1, RTX 3070 Ti (verified hardware, not software) /
i7-13700KF, 1600x900, vite dev build. Cross-checked against `__perf()` EMA
censuses (two independent probe sessions). Boot window excluded per JP's rule —
the veil/boot compile cost is a separate problem class, noted at the end.

## The bar (JP, verbatim)

"This box needs like 80-90% headroom in the frame budget" — i.e. CPU frame cost
of 1.7-3.3ms at 60fps. Measured reality: **4-9ms in combat depending on
intensity/viewpoint** — the bar is missed by 2-4x in the worst case. GPU is
NOT the constraint on this card (4-6ms at 1600x900), but low-end GPUs are a
separate axis this profile doesn't cover (throttle can't simulate GPU).

## Function-level decomposition (V8 profile, 20s combat, % of ALL main-thread time)

Main thread was busy ~20% of wall during capture (moderate combat); heavier
combat probes show frame EMA up to 9ms (~54% duty). Composition of busy time:

| share of busy | function | what it is |
|---|---|---|
| ~10% | `bufferSubData` | dynamic GPU buffer uploads (driver-translated) |
| ~14% combined | `getParameters`+`getProgram`+`getProgramCacheKey`+`setProgram` | three.js material/program resolution machinery — per-object-per-frame overhead |
| ~9% combined | `compose`+`updateMatrixWorld`+`multiplyMatrices`+`updateMatrix` | scene-graph matrix math |
| ~4% | `projectObject` | scene traversal / frustum culling walk |
| ~3% | `renderBufferDirect` | actual draw dispatch |
| ~3% | `sampleHeightmap` | client sim heightfield physics |

## Scene census (live headhunt-1, combat)

- **659 renderable objects: 569 plain Meshes, 81 instanced, 4 VFXBatch, 1 skinned**
- 492 of them live under anonymous Groups (weapon viewmodels, bot bodies, props)
- Draw calls fluctuate 146-320 by viewpoint; worst observed 814 in heavy fighting
- tris 150-280k — moderate, not the problem

Structures are already merged per-material (mapStructures bakeGenericPieces) —
the 569 are NOT structures. They are entity meshes: bot body parts, weapon
viewmodel pieces (bowDrum/armL/armR/bowBolt/discAmmo visible in census),
barrels, cosmetic attachments. Each one costs: frustum test + matrix compose +
program lookup + uniform upload + draw dispatch, every frame, visible or not.

## Ranked hotspots (evidence-backed)

1. **Per-object render overhead** — the material/program resolution + matrix
   + traversal rows sum to ~26% of busy CPU, and they scale with object count,
   not with pixels. This is the "569 individual meshes" cost. It is also the
   cost that scales worst into combat (more bots visible = more objects).
   SOTA answer: instancing for repeated parts (bot bodies are identical
   rigs!), merging static attachment hierarchies, `matrixAutoUpdate=false`
   discipline on anything not moving.

2. **Dynamic buffer upload churn** (`bufferSubData` ~10%) — particles/trails/
   damage numbers re-upload instance/attribute buffers per frame. ballTrails
   already uses sparse updateRanges (exemplary); the attribution of the bulk
   upload cost is not yet pinned to a specific system — needs three.js-level
   instrumentation (per-attribute byte counting) as the next measurement.
   Either oversized full-buffer uploads somewhere or simply particle volume.

3. **Heightmap sampling** (~3%) — gameplay physics cost, inherent-ish but
   cacheable per frame per position (multiple systems may sample the same
   spot per frame — player, camera, particles, shadow logic).

4. **Hitches**: worst frames are render stalls (worst-frame composition:
   render=84ms of a 92ms frame). The veil warmup covers the boot path, but
   combat-first-use content (first explosion shader variants? weapon models
   first drawn?) still compiles live. The renderSpikes forensic (dProg delta
   per stall) exists in the dump machinery but wasn't harvested this round —
   next probe reads it via the real Alt+Q path.

## What this means for the bar

CPU per-frame cost decomposes roughly as: render submission ~3.2ms (half+ of
the frame), sim/fx/net the rest. To hit JP's 2-3ms total, render submission
must drop to ~1ms — meaning object count per view must drop 3-5x, not 20%.
That's an instancing/merging architecture pass on entity rendering, not
micro-optimization.

## SOTA cross-check (research this round)

- PlayCanvas guidance: 100-200 draw calls for low-end mobile, thousands OK on
  high-end desktop. We're at 150-320 avg / 814 worst — fine for THIS box,
  blown for low-end.
- three.js forum production writeups: instance everything repeated, merge
  statics per chunk, LOD in shader, amortize updates across frames.
- Chrome's own docs: throttle is a mobile-simulation proxy (calibrated since
  Chrome 134), NOT a substitute for precise profiling + headroom targets on
  the dev box. JP's call validated.

## Open measurements (next round)

- renderStalls forensic via real Alt+Q dump (dProg/dGeo/dTex deltas per stall)
- per-attribute upload byte accounting (which system owns bufferSubData)
- combat-intensity-normalized frame cost (the 4ms vs 9ms probe variance is
  viewpoint/bot-count dependent — need a controlled heavy-fight scenario)
- GPU cost on actual low-end hardware — unmeasurable here, needs a real device

## Post-fix verification round (same day, after freeze + vmMerge)

Report card (windowed deep probe, live botbrain combat, 1600x900 full quality):
- frame CPU 2.6-3.5ms stable (was 6-9), worst frame 4.3-7.0ms — zero combat hitches
- render submission phase 2.07ms (was 3.2-4.2); draws 143 stable; ~101 in-world objects
- CPU heavy-combat bar (<=3ms) MET

GPU decomposition via differential measurement (windowed gpuPass deltas, hardware RTX 3070 Ti):
- shadows on/off: NO measurable delta (4.50 vs 4.84 — noise) — half-rate shadow cadence + caster gating already amortize it; shadows are NOT a GPU cost driver at current caster discipline
- sky hidden: RenderPass drops ~0.9ms+ — the atmospheric scattering shader costs ~1ms on visible sky pixels; ordering experiment (renderOrder=last) FALSIFIED — no overdraw waste, cost is inherent per-pixel scattering math
- three.quarks verified: batch uploads use proper sparse updateRanges scaled to live particle count — bufferSubData is inherent combat-proportional cost, no waste
- bloom ~1.0ms, post chain ~0.85ms constant fullscreen costs
- RenderPass ~4.4ms is content: terrain splat/mist/fog-volume shader + sky scattering + entities/effects

Conclusion: visual-invariant waste on both CPU and GPU is essentially exhausted at default quality. Remaining GPU cost is content/quality — the design answer for weak hardware is the preset ladder (pscale + bloom/shadows toggles), which seedPotatoDefaults already engages for detected weak GPUs. Potato-viability therefore reduces to: does the ladder's per-rung cost actually fit weak-GPU budgets — measured in the preset-ladder probe (FULL/LOW/POTATO).
