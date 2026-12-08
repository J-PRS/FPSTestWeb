# WebGPU Evaluation — 2026-12-08

Question: is WebGPU the right endgame for the shader-compile-hitch class, and what does migration actually cost Anabatic?

## What WebGPU structurally buys

- **Async pipeline compilation is native** (`createRenderPipelineAsync`). Pipeline creation never blocks the render thread by design — the entire compile-hitch class (the boot war's enemy) ceases to exist as a category, not as a mitigated symptom.
- The mitigation machinery becomes unnecessary: compileHook, spawn-compile-before-reveal, validation warming, keyspace pinning, colorspace-RT binding — hundreds of lines of hard-won scaffolding whose only purpose is working around WebGL's synchronous compile.
- Compute shaders (particles, physics, culling), higher perf ceiling, modern resource model. Real but secondary — not why we'd move.

## The cost: Anabatic's GLSL coupling is deep

three.js `WebGPURenderer` does not speak GLSL. Materials are authored in TSL (node system) or WGSL. Inventory of what must be re-authored — not translated, rewritten:

| layer | files | what lives there |
|---|---|---|
| ShaderMaterial sites | 23 | terrain clipmap + cdlod + wire, atmosphericSky, volumetricClouds, waterSurface, directionalFog, explosionLayers, ballTrails, shieldBubble, glowBatch, swarm, damageNumbers, grade (postpro), vmGhost, liveMapThumb |
| onBeforeCompile patch sites | 13 | the rim/grunge character-look system (playerMats, PlayerModel, vmBaked, playerModelMerge), terrainBlend, structSurface, vertexAO, birds, effects |

The rim/grunge patching is the visual heart of the characters — it is architecturally `onBeforeCompile`, which does not exist in the node world. Same for the terrain's custom displacement/clipmap shaders. Visual parity must be pixel-faithful — JP's standing constraint — and this look was hard-won.

Also GL-coupled infrastructure: gpuTimer/gpuPassTimer/perfHud use WebGL timer-query extensions; the probe instrumentation reads WebGL program counts; EffectComposer chain needs re-authoring against the WebGPU postprocessing flow.

## The migration path that exists

three.js WebGPURenderer ships with **two backends**: WebGPU and WebGL2. Write materials in TSL once — they compile to both. This is the only sane path: no dual maintenance, no browser-support cliff. But the compile-hitch win only materializes where the actual WebGPU backend runs.

## Browser support (Dec 2025)

- Chrome/Edge: shipped 2023, mature.
- Firefox: enabled by default since FF 141 (mid-2025), platform coverage expanding.
- Safari: shipped in Safari 26 (Sept 2025) across macOS/iOS.
- Residual older browsers exist — the WebGL2-backend fallback covers them with zero extra authoring, at WebGL compile behavior (status quo, no regression).

## Honest reframing: how big is the remaining problem?

Post-boot-war measurements: worst opening frames 174ms vs 490-610ms before, 0-2 shader programs born post-veil, hitches rare and small. The compile-hitch class is ~90% mitigated already. WebGPU's marginal value:

- **Potato devices**: compile cost scales inversely with driver quality — the residual hitches that are 174ms here are plausibly 500ms+ on a bottom-tier device. This is the strongest argument. "Potato viable" is a stated goal.
- **Permanent class removal** vs permanent mitigation maintenance: every future material/effect must currently respect the keyspace/warming discipline. Under WebGPU that discipline is simply irrelevant.
- Compute-driven features become possible (not a current need).

## Effort estimate

Weeks-scale, not months — but the risky kind of weeks: visual-parity rewrite of the game's most custom rendering, where regressions are subjective and pixel-level. Rough shape: TSL toolchain pilot (days) → peripheral shaders: sky, water, clouds, fog (1-2 weeks) → terrain clipmap system (the hardest single piece) → character rim/grunge node re-authoring → composer/grade port → perf infra + probe instrumentation port → fallback validation.

## Recommendation

Pilot-first, evidence-driven:

1. **Pilot**: port one isolated, self-contained visual shader (atmosphericSky or waterSurface) to TSL and boot the game on WebGPURenderer/WebGL2-backend behind a URL flag. Validates: toolchain, TSL authoring ergonomics, visual parity achievability, fallback integrity. Cost: days. Killable without loss.
2. Decide on pilot evidence: if parity is achievable cheaply, continue in order of isolation; if the pilot shows TSL parity is expensive/fidelity-lossy, stop — WebGL endgame is already good.
3. Full migration only after the pilot + one hard piece (terrain) prove out.

Not recommended: big-bang migration, or starting now without a pilot — the residual problem doesn't justify the risk blind.

## What this doc is not

Not a commitment. The WebGL path is verified, deployed, and measured good. This is an option document.
