# Boot War Postmortem — 2026-12-08

## Verdict

The first-seconds compile storm is dead on the online path. Root cause was not
warming coverage, not timing, not queueing — it was a **colorspace keyspace
mismatch** that made every compile-based warm structurally incapable of hitting
the cache.

## The root cause

`WebGLPrograms` keys programs on `outputColorSpace` by render-target state
(three.js `WebGLPrograms.js`):

- nothing bound → canvas `srgb`
- any render target bound → working-space `srgb-linear`

Live main-scene rendering goes through the composer's HalfFloat RT → **linear
keys**. Every `renderer.compile()` with nothing bound produced **srgb** programs
that could never match the first real draw. compile-before-reveal, spawn
warming, all of it — wasted work by construction, and the hitch landed anyway.

**Fix**: `compileParallel` binds a 1×1 linear HalfFloat RT during `compile()`.
Keys bit-match the composer path.

**Evidence** (noise-immune metric — program births, not frame times):

| metric | before | after |
|---|---|---|
| programs born per opening hitch frame | +7-10 | 0-2 per whole 3s window |
| rig-family compiles post-veil (rim/hull/physical) | every spawn | zero |

## Supporting fixes in the same stack

- `pendingSpawn` (compileHook): spawn compiles join the veil drain gate — no
  drop while shaders are literally mid-link.
- `PlayerModel.load()` gate now releases at finishLoad/dispose, not loadInner
  resolution — the time-sliced retarget/merge chain runs past the load promise.
- Rejecting rig loads release the gate (leak would hang veil to the 20s cap).
- compile-before-reveal at spawn: forced-visible synchronous issue, 150ms cap.

## Methodology lesson — the noise floor

Frame-time A/B below ~300ms worst-frame is **noise-dominated**: identical builds
measured 174ms and 540-610ms worst-frame across runs on the same day, varying
with match composition, time of day, and join-wave luck. Several experiments
below were convicted or acquitted by luck before this was understood.

**Noise-immune metrics**: program birth counts per window, program census by
keyspace, draw counts. Frame times only for effects >300ms.

## Falsified experiments (do not re-try without new evidence)

1. **Compile-chain removal** — theory: spawn compiles queued behind validation
   sweeps. Falsified: no improvement, and `compile()` is synchronous anyway.
2. **Reveal cap 150→400ms** — falsified: worse, so compile timing isn't the
   offline divergence.
3. **Shadow/postpro flip removal across the veil** — falsified: measured worse
   (350-385ms vs 174ms in the same noise band, slower veil). The
   shadows-off-during-boot design earns its keep.
4. **Joiner bake amortization keyed on live veil state** — falsified by veil
   timing regression (later found to be noise — but no evidence it helped).
5. **Dual-shadow compile warming** — failed for a structural reason: three.js
   garbage-collects the unused variant when materials flip states. Programs
   don't survive the transition they were warmed for. A real fix needs program
   pinning across transitions — three.js doesn't expose it cleanly.

## What remains (honest)

- **Offline/practice boots** intermittently compile +4-7 programs in the first
  second — mechanism unattributed (three hypotheses dead). Non-reproducing
  enough that bit-level key diffing can't catch it.
- **Shadow transitions** cost distributed small compiles (46 programs spread
  over seconds, worst single frame ~76ms) once per autoq ladder move on
  struggling hardware. Not a storm.
- **Joiner spawn CPU** — one ~175ms frame when a player joins mid-match.
  Irreducible without amortization, which measurement can't validate.
- **Dual-keyspace tax**: ~40% of the program census is colorspace duplication
  (28 srgb + 45 linear coexisting) — the vm overlay and direct-to-canvas paths
  legitimately need srgb keys. Structural to the hybrid render architecture.

## Entry-path validation status

- Online join: clean. Rejoin: clean and fast (veil drops ~2.6s, cached assets).
- Offline practice: improved but intermittent residual.
- Veil never drops before pipeline drain across all paths — structural.
