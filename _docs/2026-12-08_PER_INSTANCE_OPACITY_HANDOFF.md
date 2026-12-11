# Handoff: per-instance opacity ramp for projectile shells

2026-12-08. For the next agent picking up the visual ramp-in work.
Everything below is verified from code or measured; open items are labeled.

## Goal

Replace the current spawn SCALE ramp on projectile shells with (or offer
as an alternative) an OPACITY ramp: 20% -> 100% over ~0.2s. Requested by
JP because the scale swell reads as janky. It must be per-shell, not
per-pool, and must not regress the look of other shells.

## Current state

- Scale ramp: `rampInScale()` / `rampInStartScale()` in
  `client/src/effects/projectileVisuals.ts` (~line 327), applied in
  `updateProjectileMesh()` (`mesh.scale.setScalar(rampInScale(...))`) and
  pre-set in `buildProjectileMeshes()`. Per-weapon overrides:
  `meshRampIn`, `meshRampInDuration`, `meshStartScale`.
- Uncommitted experiment in the tree: `GONNE_CONFIG` has
  `meshRampIn: false` (`client/src/projectiles/gonneConfig.ts`) so JP can
  eyeball the no-ramp look. Revert or build on it.

## Why it is not a drop-in swap (verified)

Shells render as instances in pooled `THREE.InstancedMesh` objects
(`instPoolFor`, `syncProjectileInstance`, `client/src/effects/
projectileVisuals.ts`):

- Body materials are cached and shared (`getBodyMat`, `BODY_MAT_CACHE`);
  the shell tint rides `instanceColor`, which is RGB only - no alpha.
- Geometry is cached per shape+radius (`MESH_GEO_CACHE`) and shared.
- The material cache key already includes opacity, with the comment
  "Opacity can't fold (not part of instanceColor) so it stays in the key"
  (~line 107). The authors hit this wall before.

Consequence: setting `material.opacity` fades EVERY live instance of that
pool. A per-shell opacity needs a new mechanism.

## Measured context (why the ramp is tricky at all)

At 90 deg vertical FOV, a Gonne ball (radius 0.53m):
- 1m away: ~62% of screen height (spawn point set by `MUZZLE_LEAD = 1`).
- ~5m away: ~20% (the first frame usually shown - spawn is pre-aged by
  click latency + birth lead, up to ~50ms each at 80 m/s).
- ~16m away (0.2s): ~6%.
So the scale ramp mostly animates a shell that is already several meters
out; the "giant ball" frame is usually never presented. This is why the
scale ramp can look like an inflating balloon rather than a spawn pop.

## Candidate approaches, ranked

1. Standalone transparent mesh for the fade window, then enter the pool.
   Draw `projectile.mesh` itself with a per-shell material clone while
   `age < fadeDur`, then allocate the pool slot as today. No shader
   surgery, no global sorting change. Needs the pool allocation site and
   teardown path; find where `__inst` is assigned and where
   `syncProjectileInstance` is called from (the last grep did not return
   it - start there). Cost: one small material clone per fading shell
   (Gonne cadence ~1/s, fine).
2. Shader-level per-instance alpha. Add an `instanceAlpha`
   InstancedBufferAttribute (per InstancedMesh, so geometry may need a
   clone), patch the body material with `onBeforeCompile` to multiply
   fragment alpha, set `transparent: true`. Most general but changes
   sorting/depth behavior for ALL shells sharing that material - needs a
   visual A/B before shipping.
3. Glow-only fade. The glow material is already transparent
   (`transparent: true, depthWrite: false`, ~line 112), but it is also
   instanced with a shared material, so the same per-instance limitation
   applies. Only viable if the glow gets its own alpha attribute.
4. Per-shell material clone for the whole lifetime - rejected, defeats
   the pooling that removed ~2 draw calls per shell.
5. Fade via `instanceColor` toward black - rejected: that is a darkening,
   not opacity, and reads wrong against a bright sky.

## Prior art found (Stack Overflow, three.js tag)

- https://stackoverflow.com/questions/57203832/with-instancing-i-am-not-able-to-change-the-transparency-opacity-of-the-individ
- https://stackoverflow.com/questions/43502415/transparency-within-instanced-shapes
- https://stackoverflow.com/questions/42415869/is-it-possible-to-attain-something-like-indexed-transparency-using-three-js

## Verification

- Eyeball: gunlab sheet (`_tools/e2e/gunsheet.ts`, needs the dev server;
  it defaults to :5173 which is another project - pass the real URL).
- Numeric: the `weapondump` harness (`client/weapondump.html`,
  `client/src/weapondump.ts`) already round-trips baked material state and
  pixel-diffs renders; reuse its pattern for before/after opacity frames.
- Real GPU from WSL requires BOTH the PATH translation and the flag:
  `WSLENV=PATH/l:E2E_GPU E2E_GPU=1` (otherwise Chrome silently falls back
  to SwiftShader - this was a long-standing measurement bug, fixed in
  `_tools/e2e/browser.ts`).

## Environment gotchas (WSL on this box)

- `bun`/`node` are Windows binaries: `/mnt/c/Users/JPrice/.bun/bin/bun.exe`,
  `/mnt/c/Program Files/nodejs/node.exe`. `puppeteer-core` lives in
  `_tools/node_modules`.
- Cap greps at ~5s and scope them; `_tools` is huge.

## Related open thread (not this task)

JP reports hits feeling far easier than the model silhouette. Verified so
far: the class capsule is exactly what the debug gizmo draws (0.8m heavy),
and `TARGET_SLACK = 3` meters (`shared/combat.ts:440`) is close to the
measured ~3.1m painted-vs-reconstructed splice error. A live dump showed
`hitvis phantom=10` (server-credited hits the screen never painted) with
zero rejects/drops. The proposed experiment is a `TARGET_SLACK` dial
(3 -> 1 -> 0.5) in a soak, watching phantom/noPaint vs rejects.
