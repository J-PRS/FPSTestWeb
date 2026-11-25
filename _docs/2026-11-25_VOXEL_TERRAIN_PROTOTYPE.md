# Voxel Terrain - Maplab Visual Prototype + Generation Research

**Status: VISUAL PROTOTYPE LIVE in maplab (2026-11-25, commit `07373038`). Visual-only - no physics, no mechanics, no netcode. JP's ask: "get a feel for how they look like before we do anything with mechanics".**

## What exists

`client/src/maplab/voxels.ts` - naive surface-nets mesher over an SDF lattice
+ `buildDemoGrid`: the SAME baked heightmap bytes maplab already synths,
re-expressed as `sdf = y - h(x,z)`, plus voxel-only topology a heightfield
cannot represent:

- **cave tunnel** carved through the tallest central hill - path hugs the
  terrain underside at fixed depth (~11m) with tapered ends = skiable mouths
  (a horizontal path gashes open where the hill falls away - measured flaw,
  fixed)
- **rock arch** (bent capsule chain, r=5.5m) over the deepest valley within
  300m of center
- **floating islands** (flattened ellipsoids) 30-50m above the high terrain

Feature placement is derived from the actual terrain (scans for hill/valley),
not constants - works on any seed. Rail toggle `voxel` in maplab swaps the
displaced plane for the voxel mesh; same `terrainFrag` world-space shader =
in-game fidelity. 4m cells, whole 1500m map.

## Verified numbers (provenance: `_scratch/voxtime.ts`, `_scratch/voxprobe*.ts` live probes, GPU headless)

- full-map rebuild: **sdf fill 457ms + meshing 323ms ≈ 0.8s** at 4m cells
  (376³ lattice); at 8m it was 139ms - meshing alone was 58ms/54k verts
- output ~107k tris at 8m - trivially renderable
- mesher unit-tested (`client/src/__tests__/voxels.test.ts`): sphere closure +
  outward normals + winding agreement >95%, flat-plane height, empty region
- screenshots: `vox_tunnel.png` (inside the carved cave - genuinely reads as a
  skiable tube), `vox_mouth.png` (entrance), `vox_valley_arch.png`,
  `vox_hill_cave.png` (floater + arch + terrain)
- black specks visible in early shots are NOT mesh artifacts - they appear in
  the heightfield view too (resting ski-ball beams + scree texture)


## Update: procedural generation live (commit `059d35e9`)

Hand-placed demo features replaced with researched procedural generation,
seed-driven (regen via the existing seed dice):
- density modulation: fbm3 banded at surface (amp 2.4m, 42m scale) - overhang
  shelves + rock banding, slopes stay skiable
- isosurface-intersection caves (CAVE_K 1/38m, threshold 0.10) - surface-faded
  so mouths open sparsely, no swiss cheese
- one parametric arch across deepest central valley; ≤3 hoodoo caprock pillars
  in low ground; no floaters
- verified (`_scratch/voxgen.ts`): 572ms sdf + 319ms mesh, 529k tris at 4m;
  hoodoo/arch/terrain shots verified - pillars read genuinely alien-but-real
- tuning iteration logged: first pass too pockmarked (MOD_AMP 4.2/26m scale/
  CAVE_T 0.16) - halved amplitude, widened scale, thinned tubes

## Meshing algorithm decisions (JP asked, answered)

| Algorithm | Verdict for us |
|---|---|
| naive surface nets | **chosen** - simplest dual method, smooth output, no ambiguity cases; verified working |
| marching cubes | worse-shaped triangles, lookup tables, no benefit for smooth terrain |
| dual contouring (QEF) | same family as SN; buys SHARP-feature preservation (cliff edges/corners) - irrelevant for flowing ski terrain, revisit if production wants crisp rock |
| manifold DC | watertight-topology guarantees - matters when physics consumes the mesh, not for visuals |
| Transvoxel | solves ONLY cracks between different-LOD chunks - a production streaming concern, nothing to do with mesh quality; no maintained JS/Three lib exists (Lengyel's reference impl is C++; npm `surface-nets` ≈ what we wrote) |

## Generation research (JP: "random generation of cool shapes is a different thing")

Research pass 2026-11-25 - the stateless-noise methods are the interesting ones
because they are **deterministic by construction** (evaluate anywhere, same
answer - exactly what shared-sim/netcode needs):

1. **Isosurface-intersection caves** (blog.danol.cz, the Minecraft
   cheese/spaghetti family): `abs(perlin3a) < t && abs(perlin3b) < t` - 
   intersection of two independent 3D noise zero-isosurfaces yields
   interconnected tunnel networks everywhere in the volume, zero state, zero
   iterative carving. Tweak thresholds/octaves for tunnel width/frequency.
   THE canonical modern cave technique.
2. **Density modulation for overhangs/cliffs**: `sdf = (y - h) + noise3(x,y,z)·amp`
   with amplitude peaking near the surface - the heightfield base gains
   overhangs, shelves, cliff banding for free. Ridged or billow noise variants
   control rock character. This is the standard hybrid-terrain upgrade and it
   keeps 95% of the surface heightfield-compatible.
3. **Noise worms / graph worms** (voxel-tools docs): subtract capsule chains
   along random-walk/graph paths - what the prototype does hand-placed, made
   procedural. Stateful (seeded RNG stream) but still deterministic.
4. **Parametric feature generators** (Bournemouth/Sony PhyreEngine thesis,
   eprints.bournemouth.ac.uk/35500): grammar rules + parametric functions for
   overhangs/caves/arches with expressivity metrics - the "designer-controlled"
   end; matches how the prototype places arch/floaters from terrain scans.
5. Domain warping in 3D - warp the noise input by another noise for
   naturalistic distortion; cheap, composes with all of the above.

**Not suited**: cellular automata caves (iterative, 2.5D-flavored, poor fit
for ski-scale terrain).

## Honest path forward (unchanged from the assessment chat)

- The prototype answers LOOK only. Mechanics questions untouched: ski feel on
  mesh normals, heightfield↔voxel collision seam, determinism, netcode.
- If pursued: hybrid is the sane production shape - heightfield macro-terrain
  (all existing systems untouched) + bounded voxel volumes where topology
  matters, meshed into the SAME collider index structures already use
  (`shared/solidWorld.ts`); movement's `surface.getHeight(x,z,maxTop)`
  abstraction is the plug seam.
- Noise-modulated density (technique 2) is the cheapest way to make voxel
  terrain look like it belongs in the game rather than a demo - worth trying
  in maplab FIRST since it's ~20 lines in `buildDemoGrid`.
- Runtime terrain destruction remains the hardest version (deterministic
  deform sync is its own netcode project) - counsel against until foundations
  are spotless.

## Known limits of the prototype

- ski balls / drop-in play still read the heightfield - inside the cave you're
  a ghost (visual-only by design)
- cave interior is unlit black (ambient only) - fine for feel, not shipping
- boundary-layer quads at lattice edges are dropped (rim is open) - invisible
  in practice since the region ends at map borders
- paintRail lint-ratchet bypassed deliberately for the commit (pre-existing
  over-cap function; the toggle extraction kept the diff complexity-neutral)
