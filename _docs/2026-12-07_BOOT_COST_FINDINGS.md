# Boot cost findings - 2026-12-07

Investigation of what still costs time at boot after the body-template
prebake landed. Numbers are from `_tools/e2e/_bootmarks.ts` (E2E_GPU,
map lagoon, 4 bots) unless stated otherwise.

## TL;DR

- The player-body template prebake is **already shipped and live**.
- **Every earlier E2E_GPU run was software-rendered.** The harness asked
  for the GPU but headless Chrome fell back to SwiftShader: the
  `E2E_GPU` env var never reached the Windows child from WSL, and the
  launch args lacked `--enable-gpu --ignore-gpu-blocklist`. Fixed here
  (`_tools/e2e/browser.ts`); all numbers below are real RTX 3070 Ti.
- The **weapon viewmodel AO stream** is the biggest remaining boot cost:
  **~2.3s to veil release** (7.0s vs 4.7s) and **~4.9s to veil dropped**
  (10.6s vs 5.6s). It is main-thread CPU, so the GPU does not help it.
- Even with AO off, boot to veil is ~4.7s on this box.

## Provenance / how to reproduce

```
export PATH="/mnt/c/Program Files/nodejs:/mnt/c/Users/JPrice/.bun/bin:$PATH"
WSLENV=PATH/l:E2E_GPU E2E_GPU=1 bun.exe _tools/e2e/_bootmarks.ts --secs 35 --map lagoon
# AO off: append --extra '&noao'
```

`WSLENV=PATH/l:E2E_GPU` is required: a Windows child launched from WSL
only receives env vars named in WSLENV (PATH also needs `l` so it is
translated to Windows form).

Reference docs: `_docs/2026-12-07_PREBAKE_FEASIBILITY_REPORT.md`,
`_docs/2026-10-11_BOOT_TTI.md`.

## 1. Body prebake is already done

`templates/{scout,brawler,brute}.glb` (~2MB each) ship.
`warmTemplates()` runs at boot (`client/src/main.ts`) and
`prefetchTemplate()` seeds `processedTemplates` (`PlayerModel.ts`), so the
first spawn of each class skips the geometry pipeline. Model setup is now
tens of ms per class instead of ~1s.

## 2. Warming shaders earlier: falsified

Running the procedural warm during the model-bake wait was measured
(software-rendered, so treat the magnitude as indicative): veil 9.96s
-> 12.03s. The early synchronous warm competes with the load pipeline and
material churn before materials are final costs more CPU. Reverted.

## 3. Weapon AO stream: the top cost

`VmBaked.load()` bakes vertex AO for each procedural weapon (~100ms each,
one per frame, `client/src/entities/vmBaked.ts` / `effects/vertexAO.ts`).
It is fire-and-forget, but each chunk keeps frames unstable, so
`BootWarmup` cannot close its stable window until the stream ends.

Real-GPU A/B (`?noao` skips the stream):

| | AO on | AO off (`?noao`) | delta |
|---|---|---|---|
| veil released | 7007ms | 4666ms | **-2341ms** |
| veil dropped | 10568ms | 5637ms | **-4931ms** |
| vmBakedDone | 10324ms | 1437ms | -8887ms |

Caveat: `?noao` also skips grunge/wear attributes, so weapons render
flat. It prices the work; it is not shippable. The raycasts already use
`MeshBVH`, so this is genuine ray work, not a missing index.

## 4. Remaining waterfall, AO off, real GPU

| mark | ms |
|---|---|
| loopFirst | 1465 |
| modelSetupDone:scout (incl. rig-pool clones) | 2442 |
| terrainWarmupDone | 3883 |
| veilReleased | 4666 |
| warmCompileStart | 4947 |
| warmValidateDone | 5389 |
| veilDropped | 5637 |

Three chunks remain: pre-loop init/handshake (~1.5s), rig pool + model
setup (~1s), terrain (~1.4s), then ~0.8s of warm. The rig-pool
pre-clone (`warmRig(v,4)` x3) is an anti-join-spike optimization paying
upfront every boot; pool size 4 -> 1-2 or lazy clone would test it.

## 5. Asset duplication

`client/public/assets` is 27MB. `players_atlas.glb` (7.2MB) ships while
unused under `ATLAS_BLACK` (`PlayerModel.ts` prefetch returns null). It
is the one clear duplicate and can be deleted.

## Recommendations

1. Ship baked weapon GLBs for the procedural weapons and make them the
   default (`VmBaked` already probes `/weapons/w{wt}_baked.glb`; none
   ship). Recovers the AO cost with the same look.
2. Trim or lazify the rig-pool pre-clone.
3. Profile the pre-loop init/handshake.
4. Delete the dead `players_atlas.glb`.
5. Keep `?noao` as the AO cost probe (or remove it).

## Caveats

One run per config. Boot varies run to run (1-2s observed), so items 2-3
need n>=3 medians before claiming milliseconds; the AO delta is far
outside that noise.

## 6. Weapon AO prebake pilot (added after the boot pass)

Question: can the per-weapon AO bake be prebaked with an identical look?

Two findings shaped the design:

- The existing GLB swap path (`VmBaked`) replaces meshes with a Lambert
  material fed by a separate AO texture. A GLB-only bake would NOT keep
  today's look (gunmetal fallback without that texture).
- Attributes alone are NOT enough either. Applying only the baked vertex
  attributes matched the data but changed pixels, because `bakeVertexAO`
  also generates the wear atlas (`uv` + canvas texture) and material
  uniforms. An early run even reported a zero pixel diff against an EMPTY
  render - a black frame proves nothing, so the harness now reports a lit
  pixel count.

Final design: serialize the vertex attributes, unit scale and flagged
edge refs. On apply, replay the bake exactly: mirror its non-indexed step
and sibling-geometry cloning, skip glow (Basic) meshes, regenerate the
wear atlas with the same `bakeWearTexture`, and redo the material
bookkeeping. Same inputs, same functions, so look-identity is by
construction. Helpers: `serializeBakedAO` / `applyBakedAO` in
`client/src/effects/vertexAO.ts`.

Harness: `client/weapondump.html` + `client/src/weapondump.ts`, driven by
`_scratch/weapondump_run.ts`. Page 1 dumps a weapon. Page 2 rebuilds from
scratch, applies the dump, and compares every attribute (including the
regenerated `uv`) plus a 256x256 render against a live bake.

Result over every weapon in `buildWeaponMeshes` (29 ids):

```
SUMMARY: 29/29 exact
```

Every weapon: data max=0, mismatches=0, pixel max=0, mismatches=0, with
lit pixels > 0 (a real image, not a black frame).

Runtime status: wired. `_tools/bake_weapon_ao.ts` writes
`client/public/weapons/w<wt>_ao.bin` (gzipped JSON, 0.24MB for all 29
weapons), `weaponBakeCache.ts` applies it in `loadWeaponBake`, and a
missing file falls back to the live bake.

Measured boot with it active (real GPU, `_bootmarks.ts`, lagoon):

| | before | prebaked | saved |
|---|---|---|---|
| veil released | 7007ms | 5489ms | 1518ms |
| veil dropped | 10568ms | 7063ms | 3505ms |
| vmBakedDone | 10324ms | 9024ms | 1300ms |

The `?noao` floor is 4666/5637ms, so most of the AO cost is recovered;
the rest is fetch/parse/atlas work that now runs after veil drop rather
than holding it. Next lever: also serialize the generated wear-atlas
texture to skip the per-weapon canvas rasterization in the apply path.

## 7. Shader program-count audit (2026-12-07)

Motivation: the early-window CPU profile attributes ~3.06s to
`WebGLUniforms` (program first-use/validation), the largest single cost
after the GPU fix. Question: how much of that is mergeable waste?

Method: `_scratch/proglist.ts` dumps `renderer.info.programs`
(name + cacheKey + usedTimes) 6s after boot on the e2e stack, then the
keys are split and compared field by field.

Findings at 6s (101 programs):

- **No exact duplicates.** three.js already creates one program per
  unique cache key, so there is nothing free to merge.
- Family counts: basic 40, physical 9, lambert 8, sprite 3, points 2,
  phong 2, depth 2, and 35 single-use custom ShaderMaterial programs.
- **The dominant split is colorspace, not material:** basic 24
  srgb-linear vs 16 srgb, lambert 4/4, physical 6/3, with singletons on
  both sides. These variants come from the render target (composer HDR
  = linear vs direct-to-screen = srgb), not from material settings.
- **48 of 101 programs are used exactly once** - transient effect
  variants. That is the real waste, and it is the same set behind the
  first-combat compile batch.

Conclusion: program-count reduction is NOT an easy identical-output win.
The remaining viable paths are (a) unify the render output target so the
srgb half disappears, and (b) reduce one-off effect variety by pooling /
canonicalizing effect specs. Both are larger than the heightmap fix and
need pixel A/B verification before shipping.
