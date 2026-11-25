# Voxel Mechanics Integration Plan - heightmap + voxel seamlessness

**Status: PLAN ONLY (2026-11-25). Purpose: decide whether it's worth it. Bottom section is the honest verdict.**

## Why the architecture is closer than it looks

Audit findings (`shared/fieldSurface.ts`, `shared/solidWorld.ts`,
`server_bun/src/projContact.ts`):

1. **Movement already collides through an abstraction, not the heightfield.**
   `GroundSampler` = two methods (`getHeight(x,z)`, `getNormal(x,z,out)`);
   `FieldSurface` composites it with structure solids; `maxTop` reach-bounding
   already answers "which floor" for layered ground - the exact primitive
   overhangs need. Nothing in movement.ts knows what a heightfield is.
2. **Everything interactive hangs off two geometric primitives:**
   - point query: height/normal at (x,z) - movement, spawns, pickups, wake
     scaling (`projContact.ts:185,252`), bot ski logic, unbury
   - swept-segment contact: projectile terrain hits (`projContact.ts:269`
     terrainContact), blast/LOS occlusion, hitscan
3. **Static voxel terrain needs ZERO netcode.** The SDF is deterministic by
   construction: integer-hash value noise + bilinear heightfield reads are
   IEEE-bit-identical in every JS engine. Both sides derive the identical
   world from the same map spec/seed - exactly how the baked heightfield
   already works. Wire protocol untouched. (Runtime destruction is the
   opposite - excluded from this plan deliberately.)
4. Bots read slope through the same normals; macro-routing doesn't care.

## The two primitives in voxel form

**Point query** - a voxel column is multi-valued (overhangs). The answer:
scan the column top-down within the reach bound, using the SDF sign changes -
same `maxTop` semantic as structures. Cost ~5-10× a bilinear heightfield read
(bounded scan + interpolation). Hot paths (movement at 20Hz×64 bots) may need
a per-column cache - measurable, not fatal.

**Swept segment** - sphere tracing (raymarching with SDF-distance steps):
standard, exact enough, cost scales with path length not map size. Same
function serves projectiles, LOS, blast occlusion, hitscan.

**Capsule push-out** (`resolveBody` for walls/ceilings) - iterate along the
SDF gradient until separation; standard technique, the one piece of genuinely
new math. This is what makes cave walls solid to skiers.

## Phased plan

**Phase 0 - mechanics probe spike (2-3 days, throwaway, THE fork-in-the-road)**
Maplab-only: implement VoxelSampler (column scan + gradient normal) + naive
capsule push-out + sphere-traced drop-in. Ski down the heightfield-feel
surface, into a cave, out the other side. Answers the only questions that
matter: does the seam feel invisible, does cave skiing feel good, what does
the SDF query cost per frame. Everything later is worthless if this fails -
and it's cheap.

**Phase 1 - shared voxel world module (3-5 days, if probe passes)**
`shared/voxelWorld.ts`: deterministic SDF evaluation (port of the maplab
generator, exact), column query, sphere trace, capsule resolve. Unit-tested
against recorded traces; property tests (no tunneling at max speed, gradient
push-out terminates). Both sims consume it behind the existing GroundSampler
interface - heightfield maps unchanged (interface is the seam, not a rewrite).

**Phase 2 - integration sweep (3-5 days)**
~30-40 consumer sites: spawn placement, pickups, deployable placement,
ballSpawn, unbury rescue ("nearest air" is non-trivial in caves - bounded
search upward), wake-scale altitude (feet-above-ground reads), bot ground
clamp, chord caches. Most are one-line sampler swaps; unbury + bot terrain
awareness are the real work. Scenario tests: ski-into-cave, shell bouncing in
a tunnel, blast occlusion through rock.

**Phase 3 - rendering productionizing (3-5 days)**
Chunked meshing (32m chunks, mesh only dirty chunks), incremental rebuild,
normals already solved. LOD/Transvoxel question arrives HERE - and the honest
answer may be "no LOD v1, uniform 3-4m cells + distance fog", which is fine
for a 1500m map at ~500k tris (already measured: 57fps in the lab at 529k).

Not in any phase: runtime destruction, terrain editing in-game, voxel water.

## Cost reality

- Pilot-through-production: **2-3 weeks** of focused work
- Ongoing: SDF queries cost several× heightfield reads forever (CPU budget
  already carries 64 bots); one more world representation in every future
  gameplay feature; map authoring complexity (the synth pipeline changes
  character - erosion sims don't apply to voxels the same way)
- The determinism is free. The netcode is free. The cost is geometry-query
  CPU + integration breadth + permanent complexity.

## The honest verdict - is it worth it?

**Worth it IF:** terrain-as-gameplay is the differentiator JP wants. Cave
routes, tunnel disc shots, overhang sniper perches, pillar cover - no browser
FPS has this, and it compounds with skiing (the movement is already 3D-
aware). The architecture genuinely allows it without a rewrite - rare luck.

**Not worth it IF:** the next months should go to content depth, retention,
netcode polish, or the volatile-lane question. Voxel terrain is a multiplying
feature, not an additive one - it makes a good game more distinctive but
doesn't fix anything players currently bounce off.

**The correct next step either way is Phase 0** - it's cheap, throwaway, and
converts this document from analysis into evidence. If the cave ski-through
doesn't feel magical, close the file and keep the heightfield forever with
zero regret.
