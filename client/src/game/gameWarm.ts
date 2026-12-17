// Shader warmup cluster, extracted from gameLoop.ts (sizeWatch ceiling).
// Programs used to compile lazily mid-frame and hitch the first ~10s after
// join (render 116-134ms measured). Once the world content has landed,
// compileAsync parallel-compiles every scene material instead of stalling
// individual draws. Post-warmup stragglers (a remote's rig lands after
// join) get the same pass debounced.
import * as THREE from 'three';
import { pendingHeavy, pendingWarm, pinMaterials, pinPrograms, precompileSceneHDR, renderValidation } from './bootWarmup.js';
import { getInteriorsEpoch } from './net/mapAssets.js';
import { fxJobSample } from './loopPerf.js';
import { PlayerModel } from '../entities/PlayerModel.js';
import { warmRig } from '../entities/rigPool.js';
import { warmGibPools } from '../entities/swarms.js';
import { Explosion } from '../effects/explosion.js';
import { WEAPON_CONFIGS } from '../projectiles/index.js';
import { Projectile } from '../projectiles/Projectile.js';
import { WeaponType } from '../../../shared/weapons.js';
import { buildProjectileMeshes, releaseProjectileInstance } from '../effects/projectileVisuals.js';
import { spawnWarmTransients } from '../effects/swingTrails.js';
import { BallTrailDots } from '../effects/ballTrails.js';
import { ballParts } from '../entities/balls.js';
import { buildWeaponMeshes } from '../entities/viewmodel/weaponsGeo.js';
import { warmHandWeaponGeos } from '../entities/handWeapons.js';
import { initBlastLightPool } from '../effects/explosionLayers.js';
import { makeContouredShield, makeShieldMaterial } from '../effects/shieldBubble.js';
import { flushDebugPins } from '../effects/debugPins.js';
import { HeldCrown } from '../entities/heldCrown.js';
import { impactBurst, fxPuff, QuarksTrail } from '../effects/vfx.js';
import { drainVfxBuildQueue } from '../effects/vfxRuntime.js';
import { BallDebris, PlayerDebris } from '../effects/debris.js';
import { DeployTurret } from '../entities/DeployTurret.js';
import { DeployMortar } from '../entities/DeployMortar.js';
import { DeployCg } from '../entities/DeployCg.js';
import { DeployStation } from '../entities/DeployStation.js';
import { DeployInvstation } from '../entities/DeployInvstation.js';
import { DeployDrone } from '../entities/DeployDrone.js';
import { DeployShield } from '../entities/DeployShield.js';
import { DeployBeacon } from '../entities/DeployBeacon.js';
import { DeployTether } from '../entities/DeployTether.js';
import { DeployWatersphere } from '../entities/DeployWatersphere.js';
import { DeployPad } from '../entities/DeployPad.js';
import { DeployLoiter } from '../entities/DeployLoiter.js';
import { DeploySpider } from '../entities/DeploySpider.js';
import { DeployJammer } from '../entities/DeployJammer.js';
import { DeployMotion } from '../entities/DeployMotion.js';
import { Hopper } from '../entities/Hopper.js';
import type { Terrain } from '../world/terrain.js';
import type { GameLoopDeps, LoopState } from './gameLoop.js';

const _prewarmPos = new THREE.Vector3(0, -500, 0);
const _warmDir = new THREE.Vector3(0, 0, -1);
const _zeroVel = new THREE.Vector3();

/** The parked weapon-catalog warm group - kept so the post-validation
 *  freeze can reach it (see the freeze below). */
let warmWeaponGroup: THREE.Group | null | undefined;
let warmCrowns: HeldCrown[] = [];

function pinSweepAndPrecompile(deps: GameLoopDeps, st: LoopState): void {
  // Permanent pin sweep: compile-release churn does not end at frame 600 -
  // progdiff shows post-veil transients (blast/vfx materials created mid-match,
  // dying seconds later) recompile in mega-batches because three.js releases a
  // program when its last material disposes, and nothing post-veil was pinned.
  // Every 5th frame catches anything alive long enough to draw. Cost is one
  // scene traverse per 5 frames; benefit is programs compile once per session.
  st.pinSweepN = (st.pinSweepN ?? 0) + 1;
  if (st.pinSweepN % 5 === 0) {
    try { pinPrograms(deps.rendererSetup.renderer.info.programs ?? []); } catch { /* exact retention is best-effort */ }
    const carriers: object[] = [];
    const vmCarriers: object[] = [];
    try { pinMaterials(deps.sceneSetup.scene as never, carriers); } catch { /* best-effort */ }
    // The viewmodel is a second render scene with its own light/fog key
    // dimensions - sweeping only the world left late weapon variants
    // unpinned and unprecompiled in exactly the pass the player stares at.
    try { pinMaterials(deps.vmScene() as never, vmCarriers); } catch { /* best-effort */ }
    // Straggler precompile: pinning stops compile-RELEASE churn, but the
    // first compile of a material still lands synchronously inside render()
    // on first draw - the measured 256/485ms +11-program mid-match storms.
    // New material in the scene = a variant that will compile live soon;
    // compile() it NOW against the HDR target (correct toneMapping keys) so
    // the driver threads overlap the cost before the first draw. This must
    // also run pre-release: zero-draw-range/debugpin meshes can appear after
    // the boot compile but before veil release, and pinning them without
    // this pass used to suppress their carrier report forever.
    if (carriers.length > 0 || vmCarriers.length > 0) {
      // No rate limiter beyond the sweep cadence itself: a material draws
      // within frames of entering the scene, so a delayed precompile is a
      // missed precompile. Per-carrier compile keeps each pass cheap.
      const pc0 = performance.now();
      try { precompileSceneHDR(deps.rendererSetup.renderer, carriers, deps.sceneSetup.scene, deps.camera); } catch { /* stragglers stay lazy */ }
      try { precompileSceneHDR(deps.rendererSetup.renderer, vmCarriers, deps.vmScene(), deps.vmCamera(), true); } catch { /* vm stragglers stay lazy */ }
      fxJobSample('precompile', performance.now() - pc0);
    }
  }
}

function rewarmTick(deps: GameLoopDeps, st: LoopState): void {
  pinSweepAndPrecompile(deps, st);
  const rewarm = st.rewarmT ?? 0;
  if (rewarm > 0) {
    st.rewarmT = rewarm - 1;
    if (st.rewarmT === 0) {
      // Pin sweep, not compileAsync: compile() validates screen-colorspace
      // variants the composer pipeline never draws (useless), while what
      // actually hurts mid-match is compile-release churn - a straggler rig
      // or fx variant compiles once on first draw, then its material disposes
      // and the NEXT use recompiles. Pinning everything in the scene means
      // any variant pays its compile at most once per session. Traversal is
      // sub-ms; the compileAsync link+introspection block it replaces was
      // far costlier.
      try { pinMaterials(deps.sceneSetup.scene as never); } catch { /* best-effort */ }
    }
  }
  const count = deps.world.remotePlayers.size;
  if (count !== (st.lastRemoteCount ?? 0)) {st.lastRemoteCount = count; st.rewarmT = 90;}
  // Veil-up periodic re-sweep: team/rim/hull material patches land on
  // remotes AFTER they spawn (when team assignment arrives), and only a
  // sweep that runs after the patching validates those variants - the
  // 647ms post-veil +10prog storm was rim/hull compiles on first turn.
  // A fixed cadence closes the ordering race regardless of which system
  // patches materials when; each sweep is one hidden frame.
  // No periodic re-sweep: each sweep is a heavy validation frame that
  // RESETS the release stability window - at 60-tick cadence they held
  // the veil up continuously (measured +1.5s veil time). The final
  // release-hook sweep covers everything present at drop without
  // touching the window, since it runs inside release() itself.
  if (!st.bootWarmup?.released && count !== (st.lastSweepCount ?? -1)) {
    st.lastSweepCount = count;
    sweepSceneValidation(deps);
  }
}

function kickModelWarm(st: LoopState): void {
  // Hold the veil for the WHOLE warm pipeline from tick one: the compile
  // validation storm is certain-future work, and pendingHeavy only covers
  // it once it starts - the veil could drop in a quiet gap before that
  // and the first-hit fights paid +30-program compile bursts live.
  if (!st.warmVeilHeld) {st.warmVeilHeld = true; pendingWarm.n += 1;}
  // Full-model warm: detached PlayerModels per class variant fill the
  // retarget/atlas/AO caches the clone shelf doesn't touch. Kick at
  // first tick (not after shader-warm ~18s) so pendingHeavy holds the
  // veil over the whole multi-second bake instead of leaking it onto
  // live frames - the veil-gate fix only covers loads it sees early.
  const scratch = new THREE.Group() as unknown as THREE.Scene;
  st.warmScratch = scratch;
  for (const v of ['scout', 'brawler', 'brute'] as const) {
    const m = new PlayerModel(scratch, v);
    // Gated load (no veil:false): ungated loads never hold pendingHeavy,
    // so validation fired before rigs existed - depth+skinning compiled live.
    m.load().then((): void => { st.warmModels = [...(st.warmModels ?? []), m]; }).catch((): void => undefined);
  }
}

/** Projectile trail pools shrink to a four-deep floor, but warming one shot
 *  at a time only fills depth one. Concurrent constructors are required:
 *  each active trail holds its checkout until dispose, so four disposals
 *  afterwards leave the intended warm floor instead of the first live
 *  firefight cold-building systems in-frame. */
function warmProjectileTrailPools(): void {
  for (const cfg of WEAPON_CONFIGS) {
    if (cfg.trailParticlesPerUnit <= 0) {continue;}
    const trails: QuarksTrail[] = [];
    for (let i = 0; i < 4; i += 1) {
      try { trails.push(new QuarksTrail({ config: cfg, pos: _prewarmPos, vel: _zeroVel, age: (): number => 0 })); }
      catch { break; }
    }
    for (const t of trails) {t.dispose();}
  }
}

/** Combat-fx prewarm: projectile shells, blast variants, damage numbers
 *  all compile lazily on first use otherwise - the first firefight of a
 *  session paid +23-program compile batches mid-frame (BootWarmup hitch
 *  telemetry). Built 500m underground before the compile pass; projectile
 *  instances release after it. */
function warmCombatFx(deps: GameLoopDeps, st: LoopState): void {
  // Third-person hand props bake lazily on the first remote shot of each
  // weapon otherwise; that bake + hull weld measured as an ~11ms network
  // drain event. The catalog below warms viewmodel materials, not this
  // merged hand-prop cache.
  try { warmHandWeaponGeos(); } catch { /* generic prop fallback stays live */ }
  st.warmProjs = [];
  for (const cfg of WEAPON_CONFIGS) {
    try { st.warmProjs.push(buildProjectileMeshes(deps.sceneSetup.scene, cfg, _prewarmPos)); }
    catch { /* a config that can't cold-build stays lazy */ }
    try {
      // The mesh catalog does not cover QuarksTrail/Ribbon/RailSpiral
      // construction. First live shell use paid up to 5ms inside network
      // drain; one disposable constructor per config warms and pools those
      // systems behind the veil instead.
      new Projectile(deps.sceneSetup.scene, _prewarmPos, _warmDir, _zeroVel, cfg).dispose();
    } catch { /* a config that can't construct stays lazy */ }
  }
  warmProjectileTrailPools();
  // Blast variants: each vfx type carries distinct materials - warming
  // only the default blast left 9 families compiling on first combat.
  for (const vfx of ['splash', 'punch', 'energy', 'kinetic', 'concussion', 'arc', 'bolt', 'flak', 'emp', 'shellburst'] as const) {
    try { deps.world.explosions.push(new Explosion(deps.sceneSetup.scene, _prewarmPos, false, 0, deps.lazyTerrain(), 1, undefined, vfx)); }
    catch { /* variant stays lazy */ }
  }
  // Damage numbers: the manager is lazy-init on first hit - spawn one
  // underground so its ShaderMaterial compiles behind the veil.
  try { deps.damageNumberManager().spawn(_prewarmPos, 1, '#ffffff', deps.camera, true); }
  catch { /* stays lazy */ }
  // Quarks particle systems need EMISSION frames to validate - the pile
  // sits 500m+ from the boot camera, so the 180m distance-pause freezes
  // them before a single particle spawns and their batch programs compile
  // on first combat anyway (the post-veil numeric-variant residual).
  // Emission copies ride a few meters in front of the boot camera: inside
  // the pause radius they sim normally, the ordinary composer render
  // validates their programs across the boot frames, the veil hides the
  // artifacts, and they die of natural causes - no leak, no manual ticks.
  try {
    const fwd = new THREE.Vector3();
    deps.camera.getWorldDirection(fwd);
    const front = deps.camera.position.clone().addScaledVector(fwd, 8);
    for (const vfx of ['splash', 'energy', 'kinetic'] as const) {
      try { deps.world.explosions.push(new Explosion(deps.sceneSetup.scene, front, false, 0, deps.lazyTerrain(), 1, undefined, vfx)); }
      catch { /* variant stays lazy */ }
    }
    // One warm burst only fills pool depth one; four live concurrent bursts
    // leave the same warm floor the pool shrink policy expects in combat.
    for (let i = 0; i < 4; i += 1) {
      impactBurst(front, fwd);
      fxPuff(front, { count: 6, velMin: [-2, 1, -2], velMax: [2, 4, 2], lifeMin: 0.4, lifeMax: 0.9, colA: [1, 0.7, 0.3], colB: [1, 0.4, 0.1] });
    }
  } catch { /* emission warm stays lazy */ }
  // Held-token crowns are instanced scene-root batches constructed only when
  // the first carrier banks - exactly the post-veil physical/basic pair the
  // key probe convicts. One one-coin crown behind the veil creates and draws
  // the shell/core/beam/glow batch family; dispose after validation.
  try {
    const crown = new HeldCrown(deps.sceneSetup.scene);
    crown.follow(_prewarmPos, 2);
    crown.set(1);
    crown.update(0);
    warmCrowns.push(crown);
  } catch { /* crown warm stays lazy */ }
  warmGibPools();
}

/** Validation pass: compile() links programs but ANGLE/D3D pays real
 *  validation + pipeline creation on first DRAW - the CDP profile shows
 *  700-1500ms boot hitches and a 760ms mid-match shellburst compile all
 *  inside WebGLUniforms on first use. The warm objects sit 500m
 *  underground outside the boot frustum, so nothing ever draws them
 *  during warmup and validation lands mid-fight. One render pointed at
 *  the pile forces every warmed program through its first draw behind
 *  the veil. Fresh explosions/damage-numbers: the originals expired
 *  during the seconds-long compile, and a dead particle system draws
 *  nothing. */

/** Whole-scene validation sweep: draws every mesh present exactly once
 *  behind the veil (culling disabled across the board for one render).
 *  The pile validations cover warm-catalog content; this covers LIVE
 *  content standing in the world, which otherwise compiles on the
 *  player's first turn toward it. */
function sweepSceneValidation(deps: GameLoopDeps): void {
  try {
    const r = deps.rendererSetup.renderer;
    const culled: THREE.Object3D[] = [];
    const hidden: THREE.Object3D[] = [];
    deps.sceneSetup.scene.traverse((o): void => {
      if ((o as THREE.Mesh).isMesh && o.frustumCulled) {o.frustumCulled = false; culled.push(o);}
      // Hidden content validates never: hulls/ghosts/shimmer variants sit
      // visible=false until team/state flips - exactly the first-turn
      // compile family. One forced draw each behind the veil. Chain
      // visibility through parents still applies, so force the MESH only;
      // a hidden group stays skipped (those hide for lifecycle reasons).
      if ((o as THREE.Mesh).isMesh && !o.visible) {o.visible = true; hidden.push(o);}
    });
    renderValidation(r, deps.sceneSetup.scene, deps.camera);
    for (const o of culled) {o.frustumCulled = true;}
    for (const o of hidden) {o.visible = false;}
    // The composer chain itself: EffectMaterial/Luminance/Downsampling/
    // Upsampling passes compile on the first composer.render() - which
    // menu-idle sessions never run, so they hitched live at match join
    // (the +17prog/87ms stall in live dumps). One chain render behind
    // the veil compiles every pass material regardless of veil flow.
    // ALL passes forced on for the validation render: a pass disabled at
    // sweep time compiles nothing, and the quality ladder/settings flip
    // enabled flags AFTER the sweep - the first live frame with the new
    // configuration paid the EffectMaterial/Luminance/Downsampling storm
    // (measured +11prog/199ms in headless boot dumps). Compiling every
    // pass once covers all future configurations; restore in finally.
    const comp = deps.rendererSetup.composer;
    const enabledSnap = comp.passes.map((p): boolean => p.enabled);
    try {
      for (const p of comp.passes) {p.enabled = true;}
      comp.render(1 / 60);
    } catch { /* pass compiles stay lazy */ }
    finally { comp.passes.forEach((p, i): void => { p.enabled = enabledSnap[i]!; }); }
  } catch { /* sweep miss leaves first-look compiles lazy */ }
}

/** Explosion-variant compile fodder: every vfx family plus damage numbers -
 *  each compiles its material family once here instead of on first combat. */
function warmVariantFx(deps: GameLoopDeps): void {
  // WPOS ball-path pins are default-on production visuals but their line/
  // quad meshes construct lazily inside the entity flush - often exactly
  // on the first moving ball, one frame before they draw. Construct the
  // empty meshes here so the straggler compile owns both variants.
  try { flushDebugPins(deps.sceneSetup.scene, deps.camera.position); } catch { /* pin visuals stay lazy */ }
  for (const vfx of ['splash', 'punch', 'energy', 'kinetic', 'concussion', 'arc', 'bolt', 'flak', 'emp', 'shellburst'] as const) {
    try { deps.world.explosions.push(new Explosion(deps.sceneSetup.scene, _prewarmPos, false, 0, deps.lazyTerrain(), 1, undefined, vfx)); }
    catch { /* variant stays unvalidated */ }
  }
  try { deps.damageNumberManager().spawn(_prewarmPos, 1, '#ffffff', deps.camera, true); } catch { /* stays lazy */ }
}

/** World-space non-skinned shield probe: the vm warm covers the gun overlay
 *  keyspace and contoured rigs cover VERT_SKINNED, but the fallback sphere
 *  bubble on a remote/deployable is a distinct world-scene program. */
function validateWorldShield(deps: GameLoopDeps, r: THREE.WebGLRenderer, cam: THREE.Camera): void {
  const geo = new THREE.SphereGeometry(1, 8, 6);
  const mat = makeShieldMaterial();
  const probe = new THREE.Mesh(geo, mat);
  probe.position.copy(_prewarmPos);
  deps.sceneSetup.scene.add(probe);
  try {
    precompileSceneHDR(r, [probe], deps.sceneSetup.scene, cam);
    // ShaderMaterial cache keys carry shader-stage ids. If this probe is
    // mortal, disposing it retires those ids and the identical live shader
    // hashes as a NEW program even though the old one is pinned exactly.
    try { pinMaterials(probe as never); } catch { /* exact program pin remains */ }
  }
  finally {
    probe.removeFromParent();
    geo.dispose();
    mat.dispose();
  }
}

/** Weapon catalog compile fodder: energy-weapon glow materials (0x33FFAA
 *  family) compile when the first carrier walks into view otherwise. Keys
 *  dedupe across instances. Returns the parked group for later cleanup. */
function buildWeaponCatalogWarm(deps: GameLoopDeps): THREE.Group | null {
  try {
    const wg = new THREE.Group();
    wg.position.copy(_prewarmPos);
    buildWeaponMeshes(wg, () => -0.3);
    // Builders hide sub-parts that only appear during fire animations
    // (bowDrum bow, disc in drum - visible=false) and validation skips
    // invisible objects entirely: their materials compile on first live
    // use anyway. Force-visible for the warm; the group sits 500m
    // underground so nobody sees the artifacts.
    wg.traverse((c): void => { c.visible = true; });
    deps.sceneSetup.scene.add(wg);
    return wg;
  } catch { return null; }
}

/** Viewmodel validation pass: the vm is a SEPARATE scene the main sweep never
 *  touches - and it is guaranteed center-screen in the player's first visible
 *  frame. Its first draw compiled every weapon material live post-veil
 *  (offline boots hitch identically - it was never joiner content). Keys are
 *  birth-stable by design (vmBaked arms vertex colors + grunge attrs + the
 *  shader hook before first render), so validating pre-bake is exact. Culling
 *  and fire-animation-hidden parts forced for one render, same as the sweep. */
function validateViewmodel(deps: GameLoopDeps, r: THREE.WebGLRenderer): void {
  try {
    const vmScene = deps.vmScene();
    // First-person shield fodder: the hex-field ShaderMaterial otherwise
    // compiles on the first shielded fight in the exact vm light context.
    const shieldGeo = new THREE.SphereGeometry(0.08, 8, 6);
    const shieldMat = makeShieldMaterial();
    const shieldProbe = new THREE.Mesh(shieldGeo, shieldMat);
    vmScene.add(shieldProbe);
    // The weapon catalog is built for the world-scene warm, but the vm
    // pass lights it differently: dir+point, no fog, no shadows, direct
    // canvas output. Those are program-key dimensions, so world-validated
    // weapons still compiled on the first post-veil weapon swap. Borrow
    // the same catalog for this one vm render, then put it back - one
    // build covers both light contexts.
    const catalog = warmWeaponGroup ?? null;
    const catalogParent = catalog?.parent ?? null;
    const catalogCulled: THREE.Object3D[] = [];
    // BootHold hides the vm root. Force the ROOT visible too: an invisible
    // ancestor drops the muzzle point light out of the light count, so the
    // validation pass used to warm zero-point-light keys while the first
    // visible frame needed one-point-light keys (the residual grunge/basic
    // post-veil compile pair).
    const vmRoot = deps.lazyViewModel().group;
    const vmRootVisible = vmRoot.visible;
    vmRoot.visible = true;
    if (catalog) {
      catalog.traverse((o): void => {
        if ((o as THREE.Mesh).isMesh && o.frustumCulled) {o.frustumCulled = false; catalogCulled.push(o);}
      });
      vmScene.add(catalog);
    }
    try {
      const vmCulled: THREE.Object3D[] = [];
      const vmHidden: THREE.Object3D[] = [];
      vmScene.traverse((o): void => {
        if ((o as THREE.Mesh).isMesh && o.frustumCulled) {o.frustumCulled = false; vmCulled.push(o);}
        if ((o as THREE.Mesh).isMesh && !o.visible) {o.visible = true; vmHidden.push(o);}
      });
      const vmValidCam = new THREE.PerspectiveCamera(70, deps.camera.aspect || 1, 0.01, 50);
      vmValidCam.position.set(0, 0, 0.5);
      vmValidCam.lookAt(0, 0, 0);
      renderValidation(r, vmScene, vmValidCam);
      // The vm overlay draws direct-to-canvas in the live frame - srgb
      // output keys the RT validation never produces. The vm is ~17
      // meshes plus the parked catalog, so a null-target scissored render
      // is cheap coverage.
      try {
        r.setScissorTest(true);
        r.setScissor(0, 0, 8, 8);
        try { r.render(vmScene, vmValidCam); }
        finally {
          r.setScissorTest(false);
          r.setRenderTarget(null);
        }
      } catch { /* linear keys still warm */ }
      // Shield shells are state-triggered rather than birth-visible: if the
      // validation draw misses their exact carrier state, the compile pass is
      // still certain coverage. This carrier is one sphere; cache hits keep it cheap.
      try { precompileSceneHDR(r, [shieldProbe], vmScene, vmValidCam, true); } catch { /* shield compile stays lazy */ }
      // ShaderMaterial cache keys carry numeric shader-stage ids. If the
      // warm material dies, three drops the stage and the identical live
      // shader source hashes under a NEW id - exact program pinning alone
      // cannot match it. Keep this one specimen immortal so the stage id
      // (and the validated program) is stable for every later shield shell.
      try { pinMaterials(shieldProbe as never); } catch { /* shield pinning is best-effort */ }
      for (const o of vmCulled) {o.frustumCulled = true;}
      for (const o of vmHidden) {o.visible = false;}
    } finally {
      vmRoot.visible = vmRootVisible;
      shieldProbe.removeFromParent();
      shieldGeo.dispose();
      shieldMat.dispose();
      for (const o of catalogCulled) {o.frustumCulled = true;}
      if (catalog) {
        if (catalogParent) {catalogParent.add(catalog);}
        else {catalog.removeFromParent();}
      }
    }
  } catch { /* vm validates lazily */ }
}

/** Species instancing is material-specific: generic MeshStandard probes
 *  cannot cover the ball swarm's toon+wear body or basic outline, exactly
 *  the two programs caught in a 150ms post-veil hitch. One-instance probes
 *  share the live geometry/material but not the 512-slot buffers. */
function validateBallSwarmVariants(r: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.PerspectiveCamera, sunT: THREE.Vector3): void {
  const probes: THREE.InstancedMesh[] = [];
  try {
    for (const part of ballParts()) {
      const im = new THREE.InstancedMesh(part.geometry, part.material, 1);
      im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array([1, 1, 1]), 3);
      im.position.copy(sunT);
      im.frustumCulled = false;
      scene.add(im);
      probes.push(im);
    }
  } catch { /* ball probe coverage stays lazy */ }
  validateInstancedVariants(r, scene, cam, sunT);
  for (const im of probes) {
    try { scene.remove(im); im.dispose(); } catch { /* warm-only probe */ }
  }
}

type DeployWarmBody = { unfoldDone(): void; dispose(scene: THREE.Scene): void };
type DeployWarmCtor = new (scene: THREE.Scene, terrain: Terrain, pos: THREE.Vector3) => DeployWarmBody;

const DEPLOY_WARM_CTORS: DeployWarmCtor[] = [
  DeployTurret, DeployMortar, DeployCg, DeployStation, DeployInvstation,
  DeployDrone, DeployShield, DeployBeacon, DeployTether, DeployWatersphere,
  DeployPad, DeployLoiter, DeploySpider, DeployJammer, DeployMotion, Hopper,
];

/** First thrown deployables used to compile their grunge/basic programs in
 *  live combat. Construct the full catalog behind the veil, compile the
 *  newborn carriers explicitly, pin the variants, then dispose the bodies. */
function warmDeployableCatalog(deps: GameLoopDeps, r: THREE.WebGLRenderer, cam: THREE.Camera): void {
  const terrain = deps.lazyTerrain();
  const bodies: DeployWarmBody[] = [];
  for (const Ctor of DEPLOY_WARM_CTORS) {
    try {
      const body = new Ctor(deps.sceneSetup.scene, terrain, _prewarmPos);
      body.unfoldDone();
      bodies.push(body);
    } catch { /* one missing/broken kit does not cancel the rest */ }
  }
  if (bodies.length === 0) {return;}
  const carriers: object[] = [];
  try {
    pinMaterials(deps.sceneSetup.scene as never, carriers);
    precompileSceneHDR(r, carriers, deps.sceneSetup.scene, cam);
  } finally {
    for (const body of bodies) {try { body.dispose(deps.sceneSetup.scene); } catch { /* warm-only cleanup */ }}
  }
}

function validateInstancedVariants(r: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.PerspectiveCamera, sunT: THREE.Vector3): void {
  const probes: THREE.InstancedMesh[] = [];
  for (const colored of [false, true]) {
    const geo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
    const mat = new THREE.MeshStandardMaterial({ color: 0xFF_FF_FF });
    const im = new THREE.InstancedMesh(geo, mat, 1);
    if (colored) {im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array([1, 1, 1]), 3);}
    im.position.copy(sunT);
    im.castShadow = true;
    scene.add(im);
    probes.push(im);
  }
  cam.position.set(sunT.x + 4, sunT.y + 4, sunT.z + 14);
  cam.lookAt(sunT);
  renderValidation(r, scene, cam);
  for (const im of probes) {
    scene.remove(im);
    im.geometry.dispose();
    (im.material as THREE.Material).dispose();
  }
}

function validateWarmPrograms(deps: GameLoopDeps, st: LoopState): void {
  // Light pool FIRST: adding its lights recompiles every lit material -
  // must precede validation renders so the final-state keys are what warm.
  try { initBlastLightPool(deps.sceneSetup.scene); } catch { /* stays lazy */ }
  try {
    warmVariantFx(deps);
    // Beam/swipe variants compile on first shots otherwise. Swipes trace from
    // the passed camera: must be the warm cam or ribbons miss the frustum.
    const r = deps.rendererSetup.renderer;
    const warmCam = new THREE.PerspectiveCamera(70, deps.camera.aspect || 1, 0.1, 200);
    warmCam.position.set(_prewarmPos.x, _prewarmPos.y + 4, _prewarmPos.z + 14);
    warmCam.lookAt(_prewarmPos.x, _prewarmPos.y, _prewarmPos.z);
    const warmBeam = spawnWarmTransients(deps.sceneSetup.scene, warmCam, _prewarmPos);
    // Impact discs/sparks compile on first hits otherwise (attribution: white
    // CircleGeometry buckets). Buckets persist session-long - one spawn warms.
    try { deps.lazyEffects().spawnImpact(_prewarmPos, new THREE.Vector3(0, 1, 0)); } catch { /* stays lazy */ }
    // Ball-trail dots: shared-batch ShaderMaterial compiles on the first
    // ball fired otherwise (the numeric-program blob in prog attribution).
    try {
      const bt = new BallTrailDots(deps.sceneSetup.scene);
      bt.burst(4, _prewarmPos, 0.3, new THREE.Color(0xFF_FF_FF));
    } catch { /* stays lazy */ }
    // Weapon catalog: energy-weapon glow materials (0x33FFAA family -
    // the green-cyan ribbon owners in prog attribution) compile when the
    // first carrier walks into view otherwise. Keys dedupe across instances.
    warmWeaponGroup = buildWeaponCatalogWarm(deps);
    try { validateWorldShield(deps, r, warmCam); } catch { /* shield sphere compile stays lazy */ }
    warmDeployableCatalog(deps, r, warmCam);
    // Cold VFX construction is frame-staggered for live combat, but here
    // that defeats the validation render: queued systems do not exist yet,
    // so their ParticleEmitter/material programs are born post-veil anyway.
    // Behind the veil the queue must pay its construction cost up front.
    drainVfxBuildQueue();
    renderValidation(r, deps.sceneSetup.scene, warmCam);
    // Viewmodel pass: the vm is a SEPARATE scene the main sweep never
    // touches - and it is guaranteed center-screen in the player's first
    // visible frame. Its first draw compiled every weapon material live
    // post-veil (offline boots hitch identically - it was never joiner
    // content). Keys are birth-stable by design (vmBaked arms vertex
    // colors + grunge attrs + the shader hook before first render), so
    // validating pre-bake is exact. Culling and fire-animation-hidden
    // parts forced for one render, same as the scene sweep.
    validateViewmodel(deps, r);
    // Second pass aimed where the bake rigs park: real light context (the
    // scratch render has no lights - keys diverge), shadow pass covers depth.
    // Instanced carriers need explicit coverage: projectile/debris probes
    // sit at the underground fx pile, outside the sun ortho box, so their
    // instanced depth/color variants otherwise compile on first combat.
    const sunT = deps.sceneSetup.sun.target.position;
    validateBallSwarmVariants(r, deps.sceneSetup.scene, warmCam, sunT);
    // The sun-target pass validates the transparent ghost variants. Restore
    // before the force-draw sweep so the SAME existing sweep validates the
    // opaque combat variants too; transparency is a program-key bit, so one
    // state cannot cover the other. Exact program pinning keeps the ghost
    // programs alive after the variant materials release here.
    for (const m of st.warmModels ?? []) {try { m.setGhost(false); } catch { /* normal-state coverage still validates */ }}
    // Whole-scene validation sweep: the pile renders cover warm-catalog
    // content, but LIVE content standing in the world (remotes at spawn,
    // join-wave drops) validates only when the player happens to look at
    // it - post-veil first-turn compiles measured at +9prog/628ms. One
    // render with culling disabled across the board draws everything
    // present exactly once, behind the veil: after this, nothing present
    // at veil-drop can compile on a first look later.
    sweepSceneValidation(deps);
    // Pin validated materials: programs release on last material dispose otherwise.
    try { pinMaterials(deps.sceneSetup.scene as never); } catch { /* best-effort */ }
    // Compile fodder has done its job - the pinned programs never release,
    // so the parked weapon catalog (~550 meshes across 28 weapon groups)
    // must stop paying per-frame scene-graph tax: invisible skips the
    // projectObject walk in every render pass, frozen matrices skip the
    // updateMatrixWorld recursion. It never moves and never draws (500m
    // underground), so nothing observable changes - a live profile caught
    // the corpse walking matrix compose + frustum tests every frame.
    if (warmWeaponGroup) {
      warmWeaponGroup.traverse((c): void => {
        c.visible = false;
        c.matrixAutoUpdate = false;
        c.matrixWorldAutoUpdate = false;
      });
    }
    if (warmBeam) {try { warmBeam.dispose(); } catch { /* warm-only */ }}
  } catch { /* a validation-pass miss only means lazy hitches stay lazy */ }
}

/** Rim/team/ghost patching + sun-target parking for bake rigs: live remotes
 *  get patched onBeforeCompile chains producing DISTINCT program keys the
 *  unpatched warm never compiles - the post-veil +10prog/490-650ms storms
 *  were exactly rim/hull variants compiling on first turn. */
function patchWarmModel(m: PlayerModel, useRealWeapon: boolean, warmShield: boolean): ReturnType<typeof makeContouredShield> {
  // Real hand props are non-indexed baked geometry, unlike the indexed
  // generic placeholder gun. Inverted hulls weld real props position-only,
  // so their carriers compile a distinct no-normal program - exactly the
  // variant first live fire reveals. Alternate one warm rig onto a real
  // silhouette while keeping the generic prop covered by the others.
  if (useRealWeapon) {try { m.setWeapon(WeaponType.Disc); } catch { /* generic prop coverage remains */ }}
  try { m.setRim(0xF0_4A_4A); } catch { /* rim stays lazy */ }
  try { m.setTeamTint(0xF0_4A_4A); } catch { /* tint stays lazy */ }
  try { m.setGhost(true); } catch { /* ghost variants stay lazy */ }
  // Hulls only exist after the first setOutline - a warm rig that never
  // builds them leaves the skinned normal-extrude program unvalidated,
  // and the first enemy materializing in a match compiles it live
  // (30-50ms first-draw validation per program). Build+show them here;
  // the validation sweep force-draws hidden meshes either way.
  // Warm rigs are compiled/validated by the batch passes below; a late
  // per-rig compile here would queue redundant serialized passes against
  // the scratch-scene light context.
  try { m.setOutline(0xF0_4A_4A, { compileLate: false }); } catch { /* hulls stay lazy */ }
  // One skinned shield shell covers the VERT_SKINNED/FRAG program pair;
  // shielded remotes otherwise compile it when the first bubble appears.
  if (!warmShield || !m.object3D) {return null;}
  try {
    const probe = makeContouredShield(m.object3D);
    if (probe) {probe.mesh.visible = true;}
    return probe;
  } catch { return null; } // shield warm stays lazy
}

function patchAndParkWarmRigs(deps: GameLoopDeps, st: LoopState): { parked: THREE.Object3D[]; shieldProbe: ReturnType<typeof makeContouredShield> } {
  let shieldProbe: ReturnType<typeof makeContouredShield> = null;
  let weaponSwap = 0;
  for (const m of st.warmModels ?? []) {
    const probe = patchWarmModel(m, (weaponSwap += 1) % 2 === 0, shieldProbe === null);
    shieldProbe ??= probe;
  }
  const parked = (st.warmModels ?? []).flatMap((m) => m.object3D ? [m.object3D] : []);
  for (const obj of parked) {
    obj.userData.warmRig = true;
    obj.position.copy(deps.sceneSetup.sun.target.position);
    // GLB bakes default castShadow=false; the live path sets it in
    // prepareMesh. Without this the shadow pass skips the parked rigs
    // entirely and depth+skinning compiles when the first real rig
    // enters the shadow map mid-match (the 0.3s post-veil batch).
    obj.traverse((c): void => { (c as THREE.Mesh).castShadow = true; });
    try { deps.sceneSetup.scene.add(obj); } catch { /* bake-only */ }
  }
  return { parked, shieldProbe };
}

/** Scratch-scene compile+validation: the bake models live in a DETACHED
 *  scratch scene renderer.compile never scans - without this their variants
 *  stay uncompiled and the first remote walking into view pays them live. */
async function compileAndDisposeScratch(deps: GameLoopDeps, st: LoopState): Promise<void> {
  if (!st.warmScratch) {return;}
  try { await deps.rendererSetup.compileParallel(st.warmScratch, deps.sceneSetup.scene); }
  catch { /* a scratch compile miss only means lazy compiles stay lazy */ }
  try {
    const scratchCam = new THREE.PerspectiveCamera(70, 1, 0.1, 200);
    scratchCam.position.set(0, 1.6, 5);
    scratchCam.lookAt(0, 1, 0);
    renderValidation(deps.rendererSetup.renderer, st.warmScratch as unknown as THREE.Scene, scratchCam);
    // Rig materials pin here - dispose below would recompile the first brute.
    try { pinMaterials(st.warmScratch as never); } catch { /* best-effort */ }
  } catch { /* scratch validation stays lazy */ }
  for (const m of st.warmModels ?? []) {try { m.dispose(); } catch { /* bake-only models */ }}
  st.warmScratch = undefined;
  st.warmModels = undefined;
}

/** Projectile compile fodder release - the pooled instances return, the
 *  ribbons dispose. */
function releaseWarmProjectiles(st: LoopState): void {
  for (const v of st.warmProjs ?? []) {
    try {
      releaseProjectileInstance(v.mesh);
      if (v.glowMesh) {releaseProjectileInstance(v.glowMesh);}
      for (const r of v.ribbons) {r.dispose();}
    } catch { /* prewarm-only objects */ }
  }
  st.warmProjs = undefined;
}

export function maybeWarmShaders(deps: GameLoopDeps, st: LoopState, force = false): void {
  // Last-moment coverage: whatever the periodic re-sweeps missed (content
  // patched in their shadow) gets one final validation inside release().
  if (st.bootWarmup && !st.bootWarmup.releaseHook) {st.bootWarmup.releaseHook = (): void => sweepSceneValidation(deps);}
  // Ready-early wiring: fires at validation completion, not veil drop.
  // Server-side duplicate ready is a no-op (releaseSpawn returns
  // undefined when the seat wasn't held), so the drop-path resend is
  // harmless. Offline/solo boots have no held seat - the send is a
  // no-op there too.
  if (!st.warmValidationDoneHook) {
    st.warmValidationDoneHook = (): void => {
      try { deps.lazyNetworkManager().sendReady(); } catch { /* offline boot */ }
    };
  }
  if (st.warmed) {
    rewarmTick(deps, st);
    return;
  }
  if ((st.warmN += 1) === 1) {kickModelWarm(st);}
  // force: hidden-tab pump - no frames to spread cost over anyway, and the
  // tick gates would stretch the warm to minutes at the 1Hz timer throttle.
  // No tick-count floor: the drain check below is self-protecting -
  // heavySeen can't go true before the bake loads register pendingHeavy,
  // so firing the moment they drain can never miss rig materials. The
  // old 60-tick floor was measured pure idle wall time (~2s headless,
  // ~1s at 60fps) sitting between inputs-ready and compile-start.
  // Fire on drain, not tick count: heavy loads (rig parses, model bakes)
  // hold pendingHeavy nonzero, and their materials are exactly what the
  // compile pass must cover - warming by tick count fired up to ~10s
  // after the veil dropped on interior-less maps (shaderWarmDone 8s
  // past veilDropped in bootmarks), shielding nothing. The compile cost
  // itself re-enters pendingHeavy, so the veil holds over it too.
  if (pendingHeavy.n > 0) {st.heavySeen = true;}
  const drained = st.heavySeen === true && pendingHeavy.n === 0;
  // getObjectByName walks the whole scene - poll every 30 ticks instead of
  // per frame while interiors land (a live profile caught the scan at ~2%
  // of a match profile through getObjectByProperty).
  // Fire when BOTH inputs are settled: heavy loads drained (rig bake
  // materials exist) and the interiors application has run (interior
  // materials exist - epoch bumps even for interior-less specs, so the
  // wait is exactly until map content is processed, never longer).
  // 600-tick backstop covers a wedged map feed.
  if (!drained || (getInteriorsEpoch() === 0 && st.warmN <= 600 && !force)) {return;}
  st.warmed = true;
  // Pre-clone each armor-class rig so a mid-match join grabs one off the
  // shelf instead of paying SkeletonUtils.clone on the live frame.
  for (const v of ['scout', 'brawler', 'brute'] as const) {warmRig(v, 4);}
  // One underground blast fills the burst-spec freelists - the first real
  // explosion restarts pooled systems instead of cold builds mid-fight.
  deps.world.explosions.push(new Explosion(deps.sceneSetup.scene, _prewarmPos, false, 0, deps.lazyTerrain(), 1));
  // Projectile visuals: phong/basic shell variants compile lazily on the
  // FIRST shots of a fight otherwise - the post-veil hitch telemetry shows
  // +23-program batches mid-combat. One underground build per weapon config
  // fills the material/geo/pool caches before the compile pass; release
  // after it. Cached materials dedupe across configs naturally.
  warmCombatFx(deps, st);
  pendingHeavy.n += 1;
  performance.mark('load:warmCompileStart');
  void (async (): Promise<void> => {
    // Parallel-compile FIRST: programs link in the GPU process while the
    // main thread keeps pumping frames - the serial sync compile was the
    // boot compile wall (compile+link blocking per program). Poll-based
    // completion means the validation renders below pay only first-draw
    // validation, not compile stalls. three's compileAsync is unusable
    // here (uncatchable poll crash on material churn) - compileParallel
    // polls program objects instead.
    try { await deps.rendererSetup.compileParallel(deps.sceneSetup.scene); }
    catch { /* validation renders still run - they block-compile lazily as before */ }
    // The bake models live in a DETACHED scratch scene renderer.compile
    // never scans - without this pass their variants stay uncompiled and
    // the first remote player walking into view pays them live. Compile
    // the scratch against the real scene's light context, then dispose.
    // Shadow-depth validation: the scratch scene has no sun, so depth+skinning
    // only compiled when the first real rig entered the shadow map mid-match.
    // Park the baked rigs at the sun target (ortho box center) so the
    // validation render's shadow pass validates the variant behind the veil.
    // Rim/team-patch coverage: live remotes get setRim at team assignment
    // (game/remotes.ts) and the patched onBeforeCompile chain produces
    // DISTINCT program keys the unpatched warm never compiles - the
    // post-veil +10prog/490-650ms storms were exactly rim/hull variants
    // compiling on first turn. Patch the bake models the same way before
    // validation so those keys exist behind the veil. Color is uniform-
    // driven - one rim warms both team colors.
    const { parked, shieldProbe } = patchAndParkWarmRigs(deps, st);
    performance.mark('load:warmCompileDone');
    // Debris warm spawns HERE, not in warmCombatFx: shards live ~1-2s, so
    // spawned pre-compile they expire before the validation render ever
    // draws them - the instanced lambert variants validated never and
    // compiled live on the first post-veil kill (the +22prog batch).
    // Spawned now they are mid-flight exactly when validation renders.
    try {
      deps.world.debrisList.push(new BallDebris(deps.sceneSetup.scene, deps.lazyTerrain(), _prewarmPos, new THREE.Color(0xFF_FF_FF), 1));
      deps.world.playerDebrisList.push(new PlayerDebris(deps.sceneSetup.scene, deps.lazyTerrain(), _prewarmPos));
    } catch { /* debris warm stays lazy */ }
    validateWarmPrograms(deps, st);
    // Validation renders cover only the HDR/linear keyspace. Direct-canvas
    // render chains use a distinct srgb+toneMapped key, and the first live
    // rim/hull draw measured exactly that miss post-veil. Ghost state is
    // restored by validation here, so one batch compile covers the normal
    // combat state in both keyspaces; cache hits make the linear half cheap.
    await Promise.all(parked.map((obj): Promise<void> => deps.rendererSetup.compileParallel(obj, deps.sceneSetup.scene).catch((): void => undefined)));
    performance.mark('load:warmValidateDone');
    try { shieldProbe?.dispose(); } catch { /* bake-only shell */ }
    for (const obj of parked) {try { deps.sceneSetup.scene.remove(obj); } catch { /* bake-only */ }}
    await compileAndDisposeScratch(deps, st);
    for (const crown of warmCrowns) {try { crown.dispose(); } catch { /* warm-only */ }}
    warmCrowns = [];
    releaseWarmProjectiles(st);
    pendingHeavy.n -= 1;
    performance.mark('load:shaderWarmDone');
    if (st.warmVeilHeld) {st.warmVeilHeld = false; pendingWarm.n -= 1;}
    // Ready-early: validation complete means the client can render the
    // body smoothly - the spawn roundtrip now overlaps the post-
    // validation stability window instead of serializing after veil
    // drop (measured ~1s of dead veil time).
    try { st.warmValidationDoneHook?.(); } catch { /* ready stays on drop */ }
  })();
}
