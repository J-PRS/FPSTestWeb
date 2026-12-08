# Swarm System State — 2026-12-08

Scope: the instanced-rendering ecosystem for crowds and pickups — SpeciesSwarm
(critters), InstancedBlobShadows, the deployPool part pools (deployables +
nugget/pickup keyed pools), GlowBatch, remoteGizmo, and as of today the
instanced HeldCrown batches. They share one contract: per-species/per-shape
InstancedMesh pools, slots are instance indices, free slots are zero-scale
matrices, and content spans the map so meshes are scene-rooted with identity
transforms.

## Architecture as it stands

**Species swarms** (`entities/swarm.ts` + `entities/swarms.ts` +
`game/species/registry.ts`): one SpeciesSwarm per species, lazily created on
first spawn, never destroyed. Each swarm owns one InstancedMesh per body part
(grub/snake/gnat/roller/seeker/rakk/strifer/mine/overlord/baneling/totem/
buzzard/turretter/ball/tumbleweed + crawler/scarab at cap 512, most others
256, big species 64-128). `count = live × per` — dense packing, swap-remove
on free. Buffers grow when full and idle-shrink after ~30s of low occupancy.
Species parts are matrixWorldAutoUpdate=false, castShadow=false (the custom
instanced depth program mismatched sampler bindings — the driver dropped
those draws anyway, so nothing visible was ever cast).

**Multiplayer truth**: creatures are opt-IN in netgames — default population
is balls-only, `?creatures`/fps-creatures opts back in, `?nocreatures`
forces off. Wire-owned species (strifer/buzzard family) mint only from
server `creatures` pops. So in usual prod multiplayer matches there are NO
ambient critters — the cap-256 pools visible in prod censuses are drops
(nugget/pickup keyed pools), not species. This was a measurement-correcting
fact during the perf arc: the swarm machinery is essentially a singleplayer/
infestation-system cost, not a multiplayer one.

**Deploy/nugget pools** (`entities/deployPool.ts`): makePartPool/takeSlot/
releaseSlot — shared per-shape pools keyed by geometry for drops (each
distinct pickup silhouette = body+accent pool pair, cap 256), fixed pools
per deployable part. Some deployables (DeployTurret family) hand-roll
equivalent pools instead of the central API — same contract, separate
bookkeeping.

**HeldCrown** (as of 2026-12-08): converted from loose meshes (4 draws per
coin per carrier + per-coin material churn) to shared instanced batches
(shell/core/beam slots + GlowBatch halo), overflow siblings per the
batchPool contract. Motion/colors/decomposition verified unchanged by the
rewritten 10-test suite and live prod inspection.

## Performance state (measured 2026-12-08, prod composition)

- Empty pools now hide (`visible=false` at zero live): species swarms, blob
  shadows, deployPool users, glow batches. GL always skipped primcount-0
  draws, but the CPU-side per-object machinery (projectObject walk, program
  resolution, state setup) did not — extinct species and drained pools no
  longer pay it.
- **Not done / falsified**: frustum culling of scattered-instance pools was
  implemented and reverted same-day — measured instance spread in live
  matches is 131-146m radius (drops land map-wide), so no whole-pool bound
  can ever exit the frustum. The only correct fix would be spatially
  partitioned pools, which is not worth the complexity at current draw
  counts.
- Per-frame cost drivers that remain, in order: three.js per-draw program
  machinery (scales with live draw count — inherent), instance buffer
  uploads (quarks particles + animated pools, combat-proportional —
  sparse updateRanges already used where applicable), matrix composition
  for animated instances.

## Known structural debts

1. **Hand-rolled deploy pools** (DeployTurret/Cg/Mortar/Tether families)
   duplicate makePartPool's contract without its bookkeeping — they never
   got the empty-hide treatment and diverge in count management. The lazy
   correct move is porting them onto deployPool, not patching each.
2. **Permanent count=cap draws**: deployPool meshes keep count=cap with
   zero-scaled free slots rather than hi-water counting. GPU cost of
   degenerate vertices is small but nonzero; fixing means hi-water tracking
   in take/releaseSlot, which is fiddly because slots recycle sparsely.
3. **Species swarms never dispose**: a species spawned once keeps its
   meshes (invisible when extinct, so CPU-free) and its buffers (memory
   only). Acceptable — the alternative churn is worse.
4. **Warm-up paradox**: boot warming spawns pool instances to compile
   shaders, and some pools keep count=1 with a parked zero-scale instance
   afterwards — harmless visually, small CPU cost, untangled only if pool
   count becomes the bottleneck again.

## Verdict

The swarm/pool ecosystem is in good architectural shape: instancing is
comprehensive, empty-cost is eliminated, motion is matrix-write only. The
remaining costs scale with live content, which is the correct shape for a
crowd system — heavy-combat frames are busy because the fight is busy, not
because the machinery is wasting time.
