# 2026-12-16 - The upscale ladder: cheap GPU + neat image (reference report)

Status: RESEARCH COMPLETE, no decision taken. This doc is the cold-start
briefing for whoever picks up the "render low-res, look neat" thread.
Written after a full day of experiments in the pixel-mode pipeline;
read this before re-deriving any of it.

## The problem

Render the scene at reduced resolution to save GPU (target hardware:
chromebook-class tile GPUs), upscale to display res, keep it looking neat.
The aesthetic pain of low-res in THIS game is concentrated at EDGES:
terrain/dune interiors are smooth shading that survives downscale fine;
what dies is silhouettes, geometry edges, thin features. Reframe: the
problem is not "upscale everything better", it is "recover edge
information cheaply".

## What exists in the tree today

- Pixel modes (`fps-pscale` 1-8x divisor + `fps-pmode`): RAW (nearest),
  SMOOTH (xBR-lv2, Hyllian libretro port), FSR (EASU+RCAS, HIDDEN),
  BAYER/ATKINSON (hidden experiments). Menu row only appears above 1x.
- Upscale passes sit dead-last in the composer chain - the enabled one
  is renderToScreen at canvas resolution. (2026-12-15 fix: mid-chain
  xBR was a no-op by construction; chain order matters.)
- MSAA exists in the AA row but is HIDDEN and force-demoted to SMAA:
  `renderer.ts` - "composer-buffer resolve paints black speckle artifacts
  (worst at low res)". Never root-caused. See theory below.
- FSR1 experiment (pmode 4, `?pscale=4&pmode=4&rcas=0.3`): fully wired,
  parked hidden. EASU faithful fp32 + source-domain RCAS (FSR-Lite/atyuwen
  single-pass design, ring = bilinear blends of taps already in registers).
  USER VERDICT: raw and xBR-smooth both look better. Why: FSR1 is designed
  for 1.3x-2x per axis on anti-aliased input; we run 4x-8x per axis on
  aliased input - 4-16x beyond its envelope, exactly xBR's home turf.
  `rcas` URL param tunes sharpness 0..1 (0 = pure EASU).

## The options ladder (researched, with sources)

### 1. MSAA-then-upscale (Epic's mobile recipe) - cheapest correct edge fix
UE5 docs verbatim: "MSAA resolves geometry aliasing along edges before
the Spatial Upscaler". MSAA is the hardware geometry-aware edge oracle:
the rasterizer supersamples edge COVERAGE from real triangle data while
shading once per pixel - literally the "feed it geometry data" home-cook,
free in silicon. Cost scales with edge coverage, not fullscreen. Also
exactly the anti-aliased input spatial upscalers are specified for.
BLOCKER: the black-speckle defect (below). If fixed, this is hours not
days: unhide MSAA, verify the upscale reads the resolved multisample buffer.

### 2. TAAU (temporal upscaling) - the endgame, biggest prize
Render at 50-67% with jittered projection, reproject history, accumulate.
The ONLY technique reconstructing true sub-pixel detail; how every modern
AAA runs half-res looking native. References:
- three.js ships `TAAUNode` (WebGPU renderer only) - full reference impl:
  jitter + velocity buffer + reprojection + 9-tap Blackman-Harris resolve,
  billed as "alternative to FSR2/3". NOTE: MSAA must be disabled when
  TAAU is in use - they solve the same problem, pick one.
- alextardif.com/TAA.html - canonical hobbyist integration guide
  (velocity buffers, neighborhood clamp, resolve).
- Karis SIGGRAPH 2014 "High Quality Temporal Supersampling" + FSR2 GDC 2022.
- Browser perf proof (featurelibrary.com temporal-upscale, raw WebGPU):
  1080p native 5.3ms -> 1.8ms at half-res, resolve pass ~0.3ms.
Suitability for THIS game: unusually good - terrain/structures static,
camera-only reprojection covers most of the screen; fast projectiles/
players are the classic ghosting worst case but small screen coverage,
depth-rejection falls back to input. COST: multi-day careful port
(WebGL fragment passes, no compute needed) + ghost hunting. Requires:
velocity/motion vectors or camera-depth reprojection, history buffers,
jittered projection, neighborhood clamping.

### 3. xBRZ - the curve-stepping answer, legally poisoned
Fixes xBR's staircase on big shallow curves (wider analysis window, proper
curve awareness, vector-art look), same cost ballpark, real-time proven
in emulation. BUT: GPLv3 - derivative shader ports inherit it, a legal
question mark for any commercial future. Also still spatial-only: no
temporal coherence, edge decisions flip frame-to-frame = shimmer/crawl
on moving 3D content, same as xBR. VERDICT: skip unless license accepted.
(xBR-lv2 already in-tree is the permissively-licensed older algorithm.)

### 4. FSR1 spatial - DONE, tested, verdict negative (see above).
### 5. Neural upscalers (Anime4K etc) - wrong aesthetic training data,
   misaligned; skipped without testing.

## The MSAA black-speckle defect - NaN-poisoning theory (unverified)

Documented symptom: "composer-buffer resolve paints black speckle,
worst at low res". Proposed mechanism:

1. Some scene shader emits NaN in SOME sub-samples at geometry edges/
   silhouettes (derivative math: normalize of zero vectors, division by
   zero in lighting - classic edge-pixel NaN sources).
2. Without MSAA these are invisible-ish (unless the center sample itself
   is NaN, the pixel shades fine).
3. The MSAA resolve AVERAGES all samples - one NaN sample poisons the
   whole texel. MSAA is a NaN AMPLIFIER: sub-sample NaNs become full
   black texels.
4. Worse at low res because a much larger fraction of pixels straddle
   geometry edges - matches the documented symptom exactly.
5. The chain's SANITIZE pass kills NaNs but runs AFTER the resolve - it
   clamps the poisoned texels to black rather than preventing them, so
   it converts invisible sub-sample NaNs into visible black speckle.

If true, the fix is NOT in MSAA - it is hunting whichever scene shader
emits edge NaNs (then MSAA un-parks cleanly). Investigation plan:
- Reproduce: force MSAA on (the demote-to-SMAA lives in applyAA,
  renderer.ts ~line 487/566), capture headless with E2E_GPU=1.
- Bisect content: terrain-only? sky-only? structures? (nocreatures,
  map variants, hide object classes via existing debug toggles).
- Suspect list: normalize()/derivative use in terrain/sky/water shaders,
  anything dividing by view-space or normal lengths.
- Confirmation test: a sanitize-like NaN kill INSIDE the scene pass end
  (or per-material) should clear the speckle if the theory holds.
- Estimate: 30min if an obvious normalize() in terrain/sky; half-day if
  a rare material interaction. No way to know before looking.

## Decision state

User preference measured today: RAW and xBR-SMOOTH both beat FSR at 4x.
xBR curve-stepping acknowledged; user tempted by "quasi-vector" look.
Next decision pending: (a) invest the forensic session in the MSAA NaN
hunt and run experiment 1, or (b) skip to evaluating the TAAU port.
Recommended order: MSAA hunt first (cheap, unblocks the proven mobile
recipe), TAAU evaluation second (bigger prize, real cost).

## Related changelog entries (2026-12-15/16)

- xBR chain-order fix (upscale passes dead-last, renderToScreen owner)
- FSR1 EASU+RCAS port, source-domain redesign, rcas param, user verdict
- post/bloom auto-shed removal, atkinson settings-poison fix
