## STATUS (updated)

Resolved in commit 3ae0517b7 (terrain: baked heightfield sun shadows + LOD crack fixes):
- Distance morph reads the exact field on every level (matches terrainVert and clipmapSurface).
- Morph end clamped to the parent's morph start (`?cdlodmorphfix=0` disables).
- Measured with `_tools/e2e/_lodfullweld.ts`: before-morph-start max jump 1.91m -> 0.09m;
  in-band max 3.33m -> 1.46m.

Still open: residual far-field crack mass past morph end (mostly rim and unwelded-side
artifacts, plus error-driven refinement interacting with morph bands). Probes:
`_lodholes.ts`, `_lodclass.ts`, `_lodfullweld.ts`.

---

# Terrain LOD holes - investigation handoff (2026-12-19)

User report: literal holes in terrain at LOD level edges - horizontal
slivers, "not super visible but clearly there". KEY CLUE (user): the
slivers close up when moving closer OR further - they exist only in a
distance band. Two readings: (a) selection hysteresis - moving reselects
and the boundary leaves the area, cracks are actually there at all
distances at whatever boundary exists; (b) genuine morph-band-only
defect. Not yet discriminated.

## Suspects ranked

1. `c25672a62` (12-16) "terrain: use the shared height reader bit-exactly"
   - client sampleHeight switched from divide-per-tap to
     interpolate-then-divide (shared/heightfield semantics). RENDER
     RELEVANCE UNCERTAIN: GPU vertex shader samples the packed height
     texture itself for BOTH own height and parent chord
     (terrainShaders.ts lines ~75/80 - heightSel/parentSel dot products),
     so CPU sampleHeight is not obviously in the render path at all.
     If the shader is self-contained, this commit is innocent for
     rendering. NOT YET verified either way - check whether anything in
     the GPU path (morph uniforms, skirt depth, geometry bake) consumes
     CPU-sampled heights.

2. `47e9128ab` (12-19, today 13:50) "cdlod: numeric leaf keys + probe memo"
   - timing-correlated but audited arithmetically sound: key packing is
     collision-free for any realistic map span (ix/iz magnitudes ~hundreds
     vs 2^19 bias), probe memo key is injective in practice, cache is
     cleared on every split. weldSide/probeLevel semantics unchanged.
   - NOTE: commit has zero measurement provenance (violates repo rule) -
     bare message, no changelog, "top CDLOD CPU cost" claim unmeasured.
     If convicted OR if perf benefit can't be demonstrated, revert is
     cheap and arguably correct on provenance grounds alone.

3. Pre-existing flaw only now noticed - user admits slivers are subtle;
   no screenshot evidence exists of the crack-free state.

## Eliminated

- `55645c2f4` census tagging - metadata-only, verified.
- Nothing else touched terrainCdlod/terrainShaders/clipmapSurface since 12-10.

## Planned experiments (not yet run)

1. REPRO FIRST: maplab.html boot (fast, terrain-only - see
   _tools/e2e/_terrshot.ts pattern), camera at grazing angle over
   mid-distance terrain transitions. Get eyes on exact sliver geometry.
2. `?cdlodskirt=2` (or higher) A/B: holes vanish = cracks exceed skirt
   depth curtain (shallow-skirt tuning problem, cheap fix); holes persist
   = weld/morph/neighbor-detection logic broken.
3. `?terrainlod=ring` fallback A/B: confirms cdlod-path-specific.
4. Only then A/B against parent commits (worktree at 47e9128ab^ or
   c25672a62^ - DO NOT touch primary checkout, foreign dirty work lives
   there, backup in _scratch/foreign_backup/).
5. Shader-level check: verify parentSel chord sampling and morph lerp
   math in terrainShaders.ts vertex chunk - whether the morph target is
   the parent's TEXTURE chord or something CPU-fed.

## Design context (from code comments)

- Skirts: rim verts duplicated with skirt=1, displaced straight DOWN in
  vertex shader ONLY on sides facing a coarser neighbor (morphSides),
  depth skirtDepth * gridSpacing (default 0.4), knob ?cdlodskirt.
- weldSide: probeLevel just outside each edge (eps=0.5) -
  strictly-coarser neighbor = 1, edge welds onto parent chord.
- morphRangeOf: morph end = distance where parent genuinely replaces
  the node; start = BAND_EDGES[level] + (end-start)*MORPH_START_RATIO.
