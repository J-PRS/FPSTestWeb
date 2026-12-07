# Prebake feasibility report - kill the boot bake entirely?

2026-12-07, requested by JP: "Could we totally avoid the bake somehow? Like,
prebake or whatever, do all work upfront? Investigate, research online, write
a full report."

## TL;DR

Yes - and the striking finding is that **the prebake infrastructure already
exists in this repo and is half-shipped**. The offline anim bake pipeline
(`_tools/animbake`) writes ready clips as GLBs; the merged-atlas geometry
prebake (`players_atlas.glb`, 7.5MB) already ships with scout/brawler/brute
inside. The boot is still slow because coverage is incomplete and part of the
runtime pipeline never got the memo. This is standard industry practice -
nobody ships retargeting/geometry-processing to the runtime. The work is
finishing coverage, not inventing anything.

## 1. What the boot actually pays (measured on prod, RTX hardware)

Boot timeline to playable: ~7.7s. Decomposition marks (deployed today) prove
the shader compile+validate is only **~120ms**. The veil holds
(`holdForPipeline`) on `pendingHeavy` - the heavy-load chain:

- 3 warm class models (scout/brawler/brute) - insurance against mid-match
  join hitches
- 1 local player model
- 12 rig-pool clones (4 per variant)
- terrain, heightmap, network dial (parallel, not the bottleneck)

Per-model wall time spread across frames: roughly 1s each, interleaved.
Phase marks from a live boot (gaps in ms, brute): prep 195, skeleton 84,
vertexize 112, skinned 79, atlas phase up to 435, attach/clips small.

**The cost is real CPU work in the geometry/clip pipeline - not scheduling
waste, not shader compiles.**

## 2. What the "bake" actually is, per variant - three separate things

### A. UAL/kevdev animation retargeting (resample bake)
Re-targeting foreign animation library clips onto a rig: per-bone quaternion
math across every frame of every clip. The "multi-second main-thread block"
of the load comments. **Only applies to variants with non-empty `sources`**
(vexa, robot, mannequin family). The class bodies scout/brawler/brute ship
**native clips** (`sources: []`) - they never pay this.

### B. Geometry merge pipeline (all variants)
`processBodyGeometry`: consolidate multi-material parts, share/unify
skeletons, vertexize, merge skinned parts, merge atlas parts. This is the
measured per-model cost for class bodies - hundreds of ms each of typed-array
surgery, indexing, bounding work.

### C. AO/wear/grime vertex bake - DEAD in production
`ATLAS_BLACK = true` in prod: bodies render black+team-tint, the ~1s vertexAO
+ 4-5s raycast bake is skipped entirely, and the shipped `players_atlas.glb`
is currently dead weight (prefetch returns null under ATLAS_BLACK). The
prebake mechanism exists and works - it's just switched off with the visual
style. (Worth knowing: if the black-body style ever reverts, the prebake path
is already there.)

## 3. What already exists (the half-built prebake)

| Piece | Status |
|---|---|
| `_tools/animbake/bake.ts` - offline UAL retarget to `/assets/anims/<variant>.glb` | working, last run Oct 22 |
| Baked anim GLBs shipped | cybersoldier, knight, mannequin, polyart, robot (23-240KB each) |
| **scout/brawler/brute baked anims** | **missing - but they ship native clips, so likely unneeded** |
| `players_atlas.glb` merged-geometry prebake (incl. AO attrs) | shipped, 7.5MB, contains all 3 class variants - **dead code under ATLAS_BLACK** |
| Runtime fallback when a prebaked file is missing | silent live-bake (correct design) |
| Rig clone pool (12 pre-clones behind veil) | working - but clones still pay per-instance setup |

## 4. Online research - how everyone else does this

Uniform industry pattern, zero controversy:

- **three.ws asset pipeline docs**: "FBX is source only, never loaded in the
  browser. Bake offline at build time, ship serialized clip JSON
  (`AnimationClip.toJSON`) or GLB; runtime only deserializes." They halve
  clip bytes by writing float32-precision numbers.
- **glTF KHR_meshopt_compression**: compresses geometry AND animation
  keyframe data, decodes ~1GB/s (WASM SIMD), designed exactly for this -
  ship precomputed animation buffers, decompress in milliseconds.
  gltfpack/gltf-transform are the standard offline tooling (already used in
  this repo for model repacks - MeshoptDecoder is already wired).
- Unity/Unreal/Godot all treat retargeting + mesh merging as **import-time**
  steps precisely because runtime cost is unacceptable. No game ships
  retargeting to the client.

Serialization formats: AnimationClip round-trips losslessly through
`AnimationClip.toJSON`/`parse` (tracks are plain typed arrays) or inside a
GLB via GLTFExporter - the animbake tool already proves both paths in this
repo.

## 5. Options

### Option 1 - finish anim coverage (small)
Audit what clip work class bodies actually pay at runtime (native clips still
get surgery: stripHipXZ, dampenSway, root-motion extraction). Prebake the
surgery output into per-variant anim GLBs. Days-scale benefit only if clip
surgery is a real cost - needs measurement first (phase marks exist).

### Option 2 - full geometry prebake (the real win)
Extend the animbake pattern to the whole body pipeline: run
`processBodyGeometry` offline per variant, export the final merged
skeleton+geometry+clips as one GLB per variant. Runtime becomes: parse GLB
(meshopt decode ~ms), clone, attach - the measured clone cost is only
0.1-8ms, so boot heavy-chain collapses to noise. This eliminates the warm
models AND most of the rig-pool cost AND the mid-match join cost in one
move - the join-cost spike work (attach 48-67ms etc.) is the same pipeline.
Estimated boot improvement: 7.7s to ~2.5-3.5s (what remains: heightmap,
terrain, network, own viewmodel).

Cost: the bake script must reproduce what processBodyGeometry does with all
its material/atlas variants keyed correctly (material caching is runtime-keyed
today - the export must capture the final state). Asset weight: merged
geometry per variant ~1-3MB uncompressed, much less meshopt+brotli. Risk:
drift if body-pipeline code changes without re-baking - needs a CI check or
hash validation.

### Option 3 - workerize the runtime bake (inferior)
Runs the same CPU cost on another thread. Boot still pays the work, just
off-main-thread. More complex than Option 2 (three.js object graph across
worker boundary), strictly worse outcome. Only advantage: no asset pipeline
to maintain. Not recommended given prebake infra already exists.

### Option 4 - ungate and amortize (the cheap half-measure from earlier)
Veil drops in ~3s, bake trickles through first minute of play. Zero new
infrastructure, but the work still runs on every client every boot forever,
and early-join hitch risk remains. Fallback option if Option 2 stalls.

## 6. Recommendation

**Option 2, staged**: (1) extend `_tools/animbake` to export the fully
processed per-variant body GLB, (2) runtime prefers it (the loadGlbOrMain
fallback pattern already exists everywhere), (3) measure boot end-to-end,
(4) then slim or delete the warm-model system entirely - with joins costing
~10ms the insurance is unnecessary and boot stops paying for it outright.
This kills three birds with one pipeline: boot time, mid-match join hitches,
and per-client CPU waste.

First measurement to nail down before building: exact per-phase cost split of
the class-body load chain on a first load (marks exist - one instrumented
boot read), so the prebake targets the real cost and the report's estimates
get replaced with numbers.

## 7. Risks / open questions

- Bake drift: processed GLB goes stale when pipeline code or source models
  change. Mitigation: bake script stamps a hash of inputs; runtime warns on
  mismatch; CI check re-runs bake on relevant diffs.
- Material runtime keys: gunmetal bake / tint variants are applied per
  instance at runtime - the export must capture the post-pipeline state or
  those steps must stay runtime-cheap (they are - sub-ms per instance).
- vexa/robot/mannequin are legacy/backburner variants - prebake coverage
  should target the live class bodies first.
