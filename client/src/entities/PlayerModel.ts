import * as THREE from 'three';
import { mkGltfLoader, loadGltfCached, loadGlbOrMain } from '../gltfLoad';
import { compileAtSpawn, compileHookActive } from '../core/compileHook.js';
import { takeRig } from './rigPool.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

import { PLAYER_RADIUS, CAPSULE_CYLINDER_HEIGHT, CAPSULE_CENTER_Y } from '../core/config.js';
import { urlParams } from '../core/params.js';

import { ChildLogger } from '../core/Logger.js';
import { pendingHeavy } from '../game/bootWarmup.js';
import { glitch } from '../core/fxDiag.js';
import { buildGibParts, bakeDeathParts, type GibPart } from './playerGibs.js';

import { CLASS_BODY_SPEC, RIG_MANIFEST, ONESHOT_CLIPS,
  normBone, type AnimationState } from './playerClips.js';
import { computeRootMotionNodes } from './playerClipSurgery.js';
import { ModelFx } from './modelFx.js';
import { PlayerAnim } from './playerAnim.js';
import { PlayerCollider } from './playerCollider.js';
import { PlayerGun } from './playerGun.js';
import { PlayerDistal } from './playerDistal.js';
import { PlayerModelLod, smoothShade } from './playerModelLod.js';
import { PlayerMats, patchRimMat } from './playerMats.js';
import { PoseControl } from './playerPose.js';
import { bakeVertexAO, enhanceWeaponMaterial } from '../effects/vertexAO.js';
import { assetUrl } from '../core/assetUrl.js';
import { denormGeo, cheapSkinnedBounds, resolveMergeScope, foldOneRigid, mirrorFlip, bakeBodyAO, tintGeo, rebuildTintAttrs, planBucketMerge, mergeKey, pickAtlasMaterial, pinSheetTextures, consolidateMultiMaterialMesh, expandMultiMaterialSkinnedParts, isGripBoneR, isGripBoneL, logModelBox, makeAtlasMat, vertexizeGeo, ATLAS_BLACK, ATLAS_BLACK_LIT } from './playerModelMerge.js';
import { WeaponType } from '../../../shared/weapons.js';
export { ATLAS_BLACK } from './playerModelMerge.js';
const logger = new ChildLogger('PlayerModel');

// Rig URLs whose cached template already carries the gunmetal bake -
// the bake mutates shared geometry, so it must run exactly once per URL.
const gunmetalBaked = new Set<string>();
const gunmetalBake = new Map<string, Promise<void>>();

// Locomotion clip surgery (stripHipXZ/dampenSway/DIR8) lives in
// playerClipSurgery.ts - extracted so the layered-anim carve-up is
// testable without loading the rig.



// One mergeVertices pass per class variant - every remote of a class
// produces the byte-identical merged body, so later spawns clone the
// buffers (~memcpy) instead of re-hashing every vertex. userData
// authColor/tintMask are read-only inputs to setTeamTint - shared refs
// are safe; the clone owns the mutable `color` attr itself.
// Black-silhouette bodies: no bake, no texture sheet, no shipped atlas -
// team readability rides the outline hull + fresnel. Flip to false when
// tinkering with the generated ao/fx webp path again.
// true = Lambert ~black (normal shading reads the figure); false =
// MeshBasicMaterial 0x000000 = hard void, cheapest shader possible.

// Shared class clip set: _tools/strip_anims.ts deduped the byte-identical
// 32-clip payload (~518KB×20 files) into class_anims.glb; class rigs now
// carry zero embedded anims and every model clones these instead. Falls
// back to the file's own set when present (unstripped rigs, mannequin).
let _classAnimsP: Promise<THREE.AnimationClip[]> | null = null;
function classAnims(loader: ReturnType<typeof mkGltfLoader>): Promise<THREE.AnimationClip[]> {
  // Scout IS the pack - it keeps the shared 32-clip set embedded, so
  // stripped variants reuse its rig fetch (loadGltfCached dedupes URLs).
  _classAnimsP ??= loadGltfCached(loader, assetUrl('/assets/models/class_scout.glb')).then((g): THREE.AnimationClip[] => g.animations);
  return _classAnimsP;
}

/** Join-pipeline time-slicing: the setup chain is variant-setup work that
 *  used to run synchronously in one frame (measured 60-110ms at 4x CPU
 *  throttle - the 'constant hitches' of busy matches, since joins are
 *  constant). The model only enters the scene in finishLoad, so
 *  intermediate states are invisible and the chain can yield between
 *  stages - cost spreads across frames instead of spiking one. */
const yieldFrame = (): Promise<void> => new Promise((r): void => { setTimeout(r, 0); });

const _atlasGeoCache = new Map<string, THREE.BufferGeometry>();
const _atlasPrefetch = new Map<string, Promise<THREE.BufferGeometry | null>>();
/** Build-time atlas bake (modeldump/bake_atlas): a shipped
 *  <variant>_atlas.glb carries the merged geometry WITH baked
 *  ao/wear/grime attrs - loading it fills the same cache the runtime
 *  merge would, so mergeAtlasParts skips the whole 4-5s raycast bake.
 *  Missing file = silent live-bake fallback. */
function prefetchAtlas(variant: string): Promise<THREE.BufferGeometry | null> {
  if (ATLAS_BLACK) {return Promise.resolve(null);} // black bodies bake nothing - the atlas GLB is dead weight
  let p = _atlasPrefetch.get(variant);
  if (!p) {
    // One merged bake: players_atlas.glb carries every variant's mesh
    // named by variant - shared accessor pool + one fetch, and a single
    // compression stream across similar vertex data (the gzip win).
    p = (async (): Promise<THREE.BufferGeometry | null> => {
      const g = await loadGlbOrMain(mkGltfLoader(), assetUrl('/assets/models/players_atlas.glb'));
      const geo = g.scene.getObjectByName(variant) as THREE.Mesh | undefined;
      if (!geo?.geometry) {return null;}
      const bg = geo.geometry;
      // authColor/tintMask were stashed as attrs for the export round-trip.
      const auth = bg.getAttribute('auth');
      const tint = bg.getAttribute('tint');
      if (auth) {bg.userData.authColor = auth.array as Float32Array; bg.deleteAttribute('auth');}
      if (tint) {bg.userData.tintMask = tint.array as Float32Array; bg.deleteAttribute('tint');}
      // The bake file ships only non-derivable attrs - rebuild the three
      // derivable ones (abary/aalt pattern+altitude, awear constant fill)
      // from position+index here. bakeBaryAttrs math, indexed.
      if (!bg.getAttribute('abary')) {
        const pos = bg.getAttribute('position') as THREE.BufferAttribute;
        const idx = bg.getIndex();
        const triCount = (idx ? idx.count : pos.count) / 3;
        const abary = new Float32Array(pos.count * 3);
        const aalt = new Float32Array(pos.count * 3);
        const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
        const ab = new THREE.Vector3(), ac = new THREE.Vector3();
        for (let t = 0; t < triCount; t += 1) {
          const v = [0, 1, 2].map((k): number => idx ? idx.getX(t * 3 + k) : t * 3 + k);
          abary[v[0]! * 3] = 1; abary[v[1]! * 3 + 1] = 1; abary[v[2]! * 3 + 2] = 1;
          va.fromBufferAttribute(pos, v[0]!); vb.fromBufferAttribute(pos, v[1]!); vc.fromBufferAttribute(pos, v[2]!);
          for (let c = 0; c < 3; c += 1) {
            const p1 = [va, vb, vc][(c + 1) % 3]!, p2 = [va, vb, vc][(c + 2) % 3]!, pc = [va, vb, vc][c]!;
            ab.subVectors(p2, p1); ac.subVectors(pc, p1);
            const len = ab.length();
            const alt = len < 1e-9 ? 0 : ac.cross(ab).length() / len;
            for (const k of v) {aalt[k * 3 + c] = alt;}
          }
        }
        bg.setAttribute('abary', new THREE.BufferAttribute(abary, 3));
        bg.setAttribute('aalt', new THREE.BufferAttribute(aalt, 3));
        if (!bg.getAttribute('awear')) {bg.setAttribute('awear', new THREE.BufferAttribute(new Float32Array(pos.count).fill(0), 1));}
      }
      // Texture sheets ride along when present: {v}.webp = ao-albedo +
      // wear alpha, {v}_fx.webp = grime/edge/tint channels. Absent = the
      // vertex-attr path still carries everything (older bakes, or when
      // we tinker with the generated textures again).
      const texLoader = new THREE.TextureLoader();
      const aoT = await texLoader.loadAsync(assetUrl(`/assets/models/${variant}.webp`)).catch((): null => null);
      const fxT = await texLoader.loadAsync(assetUrl(`/assets/models/${variant}_fx.webp`)).catch((): null => null);
      for (const t of [aoT, fxT]) { if (t) { t.flipY = false; t.colorSpace = THREE.LinearSRGBColorSpace; } }
      bg.userData.__aoTex = aoT;
      bg.userData.__fxTex = fxT;
      _atlasGeoCache.set(variant, bg);
      performance.mark(`load:atlasBaked:${variant}`);
      return bg;
    })().catch((): null => null);
    _atlasPrefetch.set(variant, p);
  }
  return p;
}



// One surgered clip set per variant for the whole session: clone+rename
// is variant-deterministic and registerClip's surgery mutates in place,
// so after the first instance registers them the clips carry the surgery
// flag and every later instance binds the same finished objects - the
// O(clips x tracks x frames) surgery stops scaling with spawns. Clips are
// immutable at runtime, so sharing across mixers is safe.
// Per-stage CPU sums across every instance load - read via
// window.__pipeCpu() to attribute the per-spawn cost honestly.
const pipeCpu = { skeleton: 0, vertexize: 0, skinned: 0, atlas: 0, tail: 0, instances: 0 };
(globalThis as Record<string, unknown>).__pipeCpu = (): string => JSON.stringify(pipeCpu);

// Processed-body templates: the geometry pipeline output is variant-
// deterministic, so the first instance of a variant stashes a pristine
// clone of its finished model and every later instance clones THAT -
// skipping consolidate/vertexize/merge/atlas entirely (~580ms CPU per
// spawn measured). Materials in the stash are deep-copied once so the
// live instance's flash/tint mutations can never leak into later clones;
// each adopt re-clones them per instance through mats.prep as usual.
// Geometry stays shared across clones (SkeletonUtils.clone semantics) -
// the merge output buffers exist once per variant per session.
interface ProcessedTemplate { scene: THREE.Group; modelScale: number; feetOffsetY: number; lodGeoBuckets: number[][] | null; animations?: THREE.AnimationClip[] }
const processedTemplates = new Map<string, ProcessedTemplate>();

/** templatedump harness access - the finished body pre-export. */
export function getProcessedTemplate(variant: string): ProcessedTemplate | undefined {
  return processedTemplates.get(variant);
}

/** templatedump harness access - the surgered per-variant clip set, so the
 *  bake can embed exactly what the runtime would have computed. */
export function getVariantClips(variant: string): THREE.AnimationClip[] | undefined {
  return variantClipsCache.get(variant);
}

/** Bake-time seeding: a shipped templates/<variant>.glb fills the same
 *  cache the first live process would - the runtime never pays even the
 *  first-per-variant pipeline when the bake file exists. */
export function seedProcessedTemplate(variant: string, tmpl: ProcessedTemplate): void {
  if (!processedTemplates.has(variant)) {processedTemplates.set(variant, tmpl);}
}

// One baked-template fetch per variant per session - the parse seeds
// processedTemplates before the first spawn of that variant decides its
// path. Missing file = silent live-process fallback, same as the atlas.
// The URL carries ASSET_VERSION (content hash), so a rebake busts the
// immutable cache automatically - no hand-bumped constant to forget.
const _templatePrefetch = new Map<string, Promise<boolean>>();
// Boot kicks this off for the class variants so the fetches ride the
// network-connect window instead of starting inside the first spawn.
export function warmTemplates(variants: string[]): void {
  for (const v of variants) {void prefetchTemplate(v);}
}
/** Worn-gunmetal rigs: matte recipe is cheap - flatten the template's
 *  metalness synchronously so clones inherit it. The AO+wear+grime BAKE is
 *  expensive (~1s), so it runs on a macrotask: the model shows immediately,
 *  the grunge lands a beat later via mats.rearm (clones share baked
 *  geometry, and rearm copies the shader hook + tex refs onto material
 *  clones). Idempotent per rig URL. */
function ensureGunmetalBake(url: string, gltf: Awaited<ReturnType<typeof loadGltfCached>>): void {
  if (gunmetalBaked.has(url)) {return;}
  gunmetalBaked.add(url);
  gltf.scene.traverse((o): void => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) {return;}
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const sm = m as THREE.MeshStandardMaterial;
      if (sm.isMeshStandardMaterial) {sm.metalness = 0.1; sm.roughness = 0.72; sm.userData.__wearInt = 2.5;}
    }
  });
  gunmetalBake.set(url, new Promise((res): void => {
    // Deferred a macrotask but still heavy - count it against
    // the veil gate or the veil drops into this bake's frame.
    pendingHeavy.n += 1;
    setTimeout((): void => {
      performance.mark('load:aoBakeStart');
      void (async (): Promise<void> => {
        try { await bakeVertexAO(gltf.scene as THREE.Group, { grime: true, wearBoost: 0.5, edgeAngle: 28 }); }
        finally { pendingHeavy.n -= 1; res(); }
        performance.mark('load:aoBakeDone');
      })();
    }, 0);
  }));
}

function prefetchTemplate(variant: string): Promise<boolean> {
  let p = _templatePrefetch.get(variant);
  if (!p) {
    p = (async (): Promise<boolean> => {
      const g = await loadGlbOrMain(mkGltfLoader(), assetUrl(`/assets/models/templates/${variant}.glb`));
      // The exported template root becomes a CHILD of the loader's wrapper
      // scene - the metadata extras ride its userData, not the wrapper's.
      let meta: { modelScale?: number; feetOffsetY?: number; lodGeoBuckets?: number[][] | null } = {};
      let root: THREE.Object3D | undefined;
      g.scene.traverse((o): void => {
        if (meta.modelScale === undefined && o.userData.__tmpl) {
          meta = o.userData.__tmpl as typeof meta;
          root = o;
        }
      });
      if (meta.modelScale === undefined || !root) {return false;}
      // Seed the exported root itself, not the loader wrapper - the entity
      // positions/rotates this.model directly, and the baked fit transforms
      // must live on that same node or they double-compose.
      root.removeFromParent();
      root.traverse((o): void => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) {return;}
        const geo = mesh.geometry as THREE.BufferGeometry;
        // glTF custom attrs round-trip lowercased with an underscore
        // prefix - rename back to what the shaders bind.
        for (const [baked, live] of [['_arough', 'aRough'], ['_AROUGH', 'aRough'], ['_ametal', 'aMetal'], ['_AMETAL', 'aMetal']] as const) {
          const a = geo.getAttribute(baked);
          if (a) {geo.setAttribute(live, a); geo.deleteAttribute(baked);}
        }
        const auth = geo.getAttribute('auth') ?? geo.getAttribute('_AUTH');
        const tint = geo.getAttribute('tint') ?? geo.getAttribute('_TINT');
        if (auth) {geo.userData.authColor = auth.array as Float32Array; geo.deleteAttribute('auth'); geo.deleteAttribute('_AUTH');}
        if (tint) {geo.userData.tintMask = tint.array as Float32Array; geo.deleteAttribute('tint'); geo.deleteAttribute('_TINT');}
        // The bake strips constant/redundant attrs - rebuild them here:
        // color IS the authColor array content, aRough/aMetal are per-mesh
        // constants stashed in the mesh extras.
        const ac = geo.userData.authColor as Float32Array | undefined;
        if (!geo.getAttribute('color') && ac) {
          geo.setAttribute('color', new THREE.BufferAttribute(ac.slice(), 3));
        }
        const vm = (mesh.userData.__vm ?? {}) as { rough?: number; metal?: number };
        const n = (geo.getAttribute('position') as THREE.BufferAttribute).count;
        if (!geo.getAttribute('aRough') && vm.rough !== undefined) {
          geo.setAttribute('aRough', new THREE.BufferAttribute(new Float32Array(n).fill(vm.rough), 1));
        }
        if (!geo.getAttribute('aMetal') && vm.metal !== undefined) {
          geo.setAttribute('aMetal', new THREE.BufferAttribute(new Float32Array(n).fill(vm.metal), 1));
        }
      });
      seedProcessedTemplate(variant, {
        scene: root as THREE.Group,
        modelScale: meta.modelScale,
        feetOffsetY: meta.feetOffsetY ?? 0,
        lodGeoBuckets: meta.lodGeoBuckets ?? null,
        // Bakes made before the animation embed carry none - the load
        // chain then falls back to the class-rig clips path, same as
        // having no template at all.
        animations: g.animations.length > 0 ? g.animations : undefined,
      });
      return true;
    })().catch((): boolean => false);
    _templatePrefetch.set(variant, p);
  }
  return p;
}

const variantClipsCache = new Map<string, THREE.AnimationClip[]>();
function variantClips(variant: string, raw: THREE.AnimationClip[], renameRoot: boolean): THREE.AnimationClip[] {
  let out = variantClipsCache.get(variant);
  if (!out) {
    out = raw.map((c): THREE.AnimationClip => {
      const cl = c.clone();
      if (renameRoot) {
        for (const t of cl.tracks) {
          if (t.name.startsWith('scout.')) {t.name = variant + t.name.slice('scout'.length);}
        }
      }
      return cl;
    });
    variantClipsCache.set(variant, out);
  }
  return out;
}

export type { AnimationState } from './playerClips.js';

export type PlayerModelVariant = 'robot' | 'mannequin' | 'knight' | 'scifisoldier' | 'cybersoldier' | 'vexa' | 'polyart' | 'brute' | 'juggernaut' | 'juggernaut_og' | 'juggernaut_brick' | 'juggernaut_wedge' | 'juggernaut_bld' | 'juggernaut_kit' | 'juggernaut_scp' | 'juggernaut_shell' | 'light_scp' | 'light_plate' | 'light_brick' | 'light_shell' | 'dreadnought' | 'brawler' | 'scout';

















export class PlayerModel {
  private scene: THREE.Scene;
  model: THREE.Group | null = null; // public - ModelFx writes lean/pivot
  private modelScale = 0.5;
  // Vertical lift for rigs whose authored origin isn't at their feet -
  // keeps the mesh's lowest point on the logical entity position.
  private feetOffsetY = 0;
  // Disposed before the GLB finishes loading (pruned remote, ?dummy reaped
  // by the roster cleanup): the async onLoad must not re-add the mesh or
  // repopulate animations - that zombie re-add was the invisible-model bug.
  private _disposed = false;

  // Read-only access to the loaded object3D (debug tooling)
  get object3D(): THREE.Group | null { return this.model; }
  /** Anim host surface - reads live so the rig fallback's pose/variant
   *  re-assignment in load() stays visible to the controller. */
  get disposed(): boolean { return this._disposed; }
  // Mixer, clip table, fades, and the anim state machine live in
  // playerAnim.ts - this is the host it reads back through.
  readonly anim = new PlayerAnim(this);
  /** PlayerVisuals reads the raw state by bracket for its own cascade. */
  get currentState(): AnimationState { return this.anim.currentState; }
  /** True while a dedicated directional clip drives the current action. */
  get dirClipActive(): boolean { return this.anim.dirClipActive; }
  /** Clip table (posedump reaches it by bracket cast). */
  get animations(): Map<string, THREE.AnimationAction> { return this.anim.animations; }
  // Debug hitbox wireframe (geometry, hex, debug/force visibility,
  // class-capsule restash) lives in playerCollider.ts.
  private readonly collider = new PlayerCollider();
  // Post-mixer pose corrections (aim pitch, hip-fire hold, spine lock,
  // IK foot snap) live in playerPose.ts - PoseControl owns the bone
  // lists it writes into.
  pose: PoseControl; // public - PlayerAnim drives it as host state
  /** Trickle the UAL retarget bake across frames - set for warm/background
   *  loads so a mid-match variant join can't land the bake in one frame. */
  amortizeBake = false;

  /** Live-tune the hand-bone mount rotation (posedump loop) - deg euler. */
  debugSetGunRot(x: number, y: number, z: number): void {
    this.gunCtl.setRotDeg(x, y, z);
  }

  /** Live-tune the hold pose (posedump iteration loop) - deg per role. */
  debugSetHold(upper: [number, number, number], lower: [number, number, number], hand: [number, number, number], lUpper: [number, number, number] = upper.map((v): number => -v) as [number, number, number], lLower: [number, number, number] = lower, lHand: [number, number, number] = hand): void {
    this.pose.debugSetHold(upper, lower, hand, lUpper, lLower, lHand);
  }
  // Weapon-swap dip - mirrors the first-person viewmodel's lower→raise:
  // the held gun drops toward the hip and the muzzle tips down, then the
  // "new" weapon comes back up. Purely cosmetic on the body model (the
  // prop gun doesn't change), but the motion is the readable swap tell.
  // Prop-gun transform + lean roll live on the gun controller
  // (playerGun.ts) - the FX pass reads them through these delegates,
  // which keep the ModelFxHost surface stable.
  private readonly gunCtl = new PlayerGun();
  get gun(): THREE.Group | null { return this.gunCtl.group; }
  get muzzleFlash(): THREE.Sprite | null { return this.gunCtl.muzzleFlash; }
  get gunUnit(): number { return this.gunCtl.unit; }
  get gunBaseY(): number { return this.gunCtl.baseY; }
  get gunBaseZ(): number { return this.gunCtl.baseZ; }
  get gunRestX(): number { return this.gunCtl.restX; }
  get gunBaseX(): number { return this.gunCtl.baseX; }
  get gunKickZ(): number { return this.gunCtl.kickZ; }
  get gunBaseQuat(): THREE.Quaternion | null { return this.gunCtl.baseQuat; }
  get gunAimPin(): boolean { return this.gunCtl.aimPin; }
  lastRoll = 0;
  private handBone: THREE.Bone | null = null;
  private mountBone: THREE.Bone | null = null;
  private handBoneL: THREE.Bone | null = null;
  // Damage flash - same white-pop the creatures do (flash timer × brighter
  // surface). Skinned materials can't use instanceColor, so we lerp each
  // material's emissive toward white and back from a cached baseline.
  /** Emissive materials captured at load for the damage white-pop -
   *  ModelFx reads this straight through the host. */
  get flashMats(): { m: THREE.MeshStandardMaterial; e: THREE.Color; i: number }[] { return this.mats.flashMats; }
  private fx = new ModelFx(this);

  // ---- Retargeted UAL clips ------------------------------------------
  // Fetch/parse/bake caches live in playerUal.ts; this class only wires
  // the baked clip table into its own mixer once it resolves.
  private currentClipName: string | null = null;
  private playingUAL = false;

  // ---- Gibs: real body parts for the death shatter ---------------------
  // Grouped at load, baked posed on death - logic lives in playerGibs.ts.
  private gibParts: GibPart[] | null = null;

  /** Posed body-part fragments at the corpse's current stance - recentered
   *  chunk geometries + their world centroids. Null until loaded / if the
   *  model has no skinned meshes (caller falls back to generic debris). */
  /** Re-baked every death - the pieces must match the corpse's CURRENT
   *  stance or the hide/swap seam shows on repeat kills. ~20 fresh
   *  BufferGeometries per call (~7ms); the 250ms full-gib budget in
   *  playerKill caps the spike in pileups. Callers flag sharedGeo -
   *  the geos ride the debris's lifetime, never disposed here. */
  deathParts(): { geo: THREE.BufferGeometry; pos: THREE.Vector3 }[] | null {
    if (!this.gibParts && this.model) {this.gibParts = buildGibParts(this.model);}
    if (!this.gibParts || !this.model) {return null;}
    return bakeDeathParts(this.model, this.gibParts);
  }

  /** 'robot' = RobotExpressive + retargeted UAL clips (backburner path).
   *  'mannequin' = the UAL's own rig - clips play natively, no retarget.
   *  'knight' = Quaternius Knight_Male - the heavy-class silhouette;
   *  native clips, armored read at distance.
   *  'scifisoldier'/'vexa'/'polyart' = the UAS class bodies -
   *  each bakes its own clip set on its own rig (vexa ships
   *  none, it stands static until a clip'd medium replaces it). */
  readonly variant: PlayerModelVariant;
  // Two classes share the mannequin rig - the rev flag gives one of them
  // the inverse material swap so they don't read identical.
  readonly mannRev: boolean;

  /** Every instance waits on the shared per-URL bake - not just the one
   *  that started it - or clones made mid-bake stay matte. */
  private rearmAfterBake(url: string): void {
    gunmetalBake.get(url)!.then((): void => {
      if (!this._disposed) {this.model?.traverse((o): void => { if ((o as THREE.Mesh).isMesh) {this.mats.rearm(o as THREE.Mesh);}});}
    }).catch((): void => {});
  }

  // The rig's load span holds the boot veil: roster rigs finish loading
  // AFTER the warm pipeline drains (probe timeline: release 6.34s vs
  // roster modelSetupDone 6.9-7.0s), so nothing else can hold the veil
  // for them - and their first visible frames compiled live in the
  // player's opening seconds. Post-boot constructions churn the counter
  // harmlessly - the drain gate is only read before release.
  private _veilHeld = false;

  private releaseVeil(): void {
    if (!this._veilHeld) {return;}
    this._veilHeld = false;
    pendingHeavy.n -= 1;
  }

  constructor(scene: THREE.Scene, variant?: PlayerModelVariant, mannRev = false) {
    this.scene = scene;
    this.variant = variant ?? (urlParams.get('model') === 'mannequin' ? 'mannequin' : 'robot');
    this.mannRev = mannRev;
    this.pose = new PoseControl(this.variant);
    // Native shoot clips carry a self-consistent torso stance - the bind
    // slerp only helps UAL-retargeted clips whose stride roll waves the
    // muzzle (see PoseControl.wantSpineLock).
    const shootClip = CLASS_BODY_SPEC[this.variant]?.anims?.['shoot'];
    // Mannequin never plays a shoot clip - its aimPin prop is the shot
    // feedback, and the bind-pose torso slerp only yanks the body off-aim.
    this.pose.wantSpineLock = this.variant !== 'mannequin' && (!shootClip || shootClip.startsWith('UAL_'));
    // The gun controller owns the mesh; a baked-geo swap invalidates the
    // wireframe capture, so it reaches back through this hook.
    this.gunCtl.onGeoSwap = (): void => {
      if (this.mats.wireframeOn) {this.mats.captureWireframe(this.model);}
      this.rebuildGunHulls(); // swapped prop geo invalidates its outline clones
    };
  }

  async load(opts?: { veil?: boolean }): Promise<void> {
    // Gate the boot veil on model setup (GLB parse + retarget bake is a
    // multi-second main-thread block) - see bootWarmup.pendingHeavy.
    // Warm-model loads pass veil:false: they amortize behind gameplay
    // (playerUal yields between clips) instead of holding the veil up.
    const gate = opts?.veil !== false;
    // Background loads (veil:false) amortize the retarget bake across
    // frames - a veil-gated load runs flat behind the cover instead.
    // (Keying this on live veil state instead was tried and reverted:
    // veil timing measurably regressed - session-veil clears before the
    // boot pipeline finishes, so boot rigs amortized late and the drain
    // gate held longer. The flat bake behind the cover is the design.)
    this.amortizeBake = !gate;
    // The gate holds until finishLoad/dispose (releaseVeil), NOT loadInner
    // resolution: the time-sliced chain (retarget bake, atlas merge) runs
    // past the load promise, and releasing at resolution let the veil
    // drop while roster rigs were still mid-pipeline - their first
    // visible frames then compiled live in the player's opening seconds.
    if (gate) {this._veilHeld = true; pendingHeavy.n += 1;}
    // A rejecting load never reaches finishLoad and the sphere-gizmo
    // fallback never disposes either - release here or pendingHeavy
    // leaks and the veil hangs to its 20s wedged-loader cap.
    try { await this.loadInner(); }
    catch (error) { this.releaseVeil(); throw error; }
  }

  private async loadInner(): Promise<void> {
    const loader = mkGltfLoader();
    const mann = this.variant === 'mannequin';
    const knight = this.variant === 'knight';
    const url = assetUrl(RIG_MANIFEST[this.variant]?.url ?? '/assets/models/RobotExpressive.glb');
    // Overlaps the rig fetch: the baked atlas load rides the same
    // workered-GLB path and lands in _atlasGeoCache before onModelLoaded.
    // modeldump (?atlasdump=1) bakes the atlas - it must not prefetch the
    // old bake or the export round-trips quantized geometry.
    const atlasP = urlParams.has('atlasdump') ? Promise.resolve(null) : prefetchAtlas(this.variant);
    // Baked templates skip even the first-per-variant pipeline - the dump
    // itself must not prefetch or it would consume its own output.
    const tmplP = urlParams.has('atlasdump') || globalThis.location?.pathname.includes('templatedump')
      ? Promise.resolve(false)
      : prefetchTemplate(this.variant);

    return new Promise((resolve, reject): void => {
      let attempts = 0;
      let fellBack = false;
      const attempt = (): void => {
      // One parse per rig URL for the whole session - SkeletonUtils.clone
      // hands each remote its own skeleton bound to shared geometry and
      // textures. A roomful of same-class bots used to pay a full GLB
      // decode + GPU upload apiece.
      performance.mark('load:rigParseStart');
      void (async (): Promise<boolean> => {
        // Template-with-animations fast path: the bake carries the
        // processed body AND the surgered clips, so the class-rig GLB
        // parse leaves the boot critical path entirely. It still loads in
        // the background for the gunmetal bake+rearm, which is designed
        // to land a beat late - the model shows immediately either way.
        // A throw anywhere in here falls through to the class chain,
        // whose retry logic then applies as before.
        try {
          const noTemplate = typeof globalThis.location?.search === 'string' && globalThis.location.search.includes('notemplate');
          if (noTemplate || !await tmplP) {return false;}
          const tmplFast = processedTemplates.get(this.variant);
          if (!tmplFast?.animations?.length) {return false;}
          if (this._disposed) { resolve(); return true; }
          const scene = SkeletonUtils.clone(tmplFast.scene) as THREE.Group;
          performance.mark(`load:rigCloneDone:${this.variant}`);
          await atlasP;
          await this.onTemplateClone({ scene, animations: tmplFast.animations }, mann, knight, tmplFast);
          performance.mark(`load:modelSetupDone:${this.variant}`);
          resolve();
          const gunmetalBg = ATLAS_BLACK ? undefined : RIG_MANIFEST[this.variant]?.gunmetal;
          if (gunmetalBg) {
            void loadGltfCached(loader, url).then((gltf): void => {
              ensureGunmetalBake(url, gltf);
              this.rearmAfterBake(url);
            }).catch((): void => {});
          }
          return true;
        } catch { return false; }
      })().then((handled): void => {
        if (handled) {return;}
      loadGltfCached(loader, url).then(
        async (gltf): Promise<void> => {
          performance.mark(`load:rigParseDone:${this.variant}`);
          if (this._disposed) { resolve(); return; }
          // Worn-gunmetal rigs: matte recipe is cheap - flatten the
          // template's metalness synchronously so the clone inherits it.
          // The AO+wear+grime BAKE is expensive (~1s), so it runs on the
          // next macrotask: the model shows immediately, the grunge lands
          // a beat later via mats.rearm (clones share baked geometry, and
          // rearm copies the shader hook + tex refs onto material clones).
          const gunmetal = ATLAS_BLACK ? undefined : RIG_MANIFEST[this.variant]?.gunmetal;
          if (gunmetal) {ensureGunmetalBake(url, gltf);}
          // Pool first - a warmed clone is free; a live SkeletonUtils.clone
          // on this frame was the w:player join spike. When a processed
          // template exists the pool's raw clones are useless anyway -
          // clone the template and skip the whole geometry pipeline.
          await tmplP;
          const tmpl = processedTemplates.get(this.variant);
          const noTemplate = typeof globalThis.location?.search === 'string' && globalThis.location.search.includes('notemplate');
          const scene = (tmpl && !noTemplate)
            ? (SkeletonUtils.clone(tmpl.scene) as THREE.Group)
            : takeRig(this.variant, gltf.scene) ?? (SkeletonUtils.clone(gltf.scene) as THREE.Group);
          performance.mark(`load:rigCloneDone:${this.variant}`);
          await atlasP; // bake file → _atlasGeoCache or null (live-bake fallback)
          const clips = gltf.animations.length > 0 ? gltf.animations : await classAnims(loader);
          // Pack clips carry scout's root-motion track (scout.position) -
          // each rig's root is named after its own variant, so rebind on
          // the per-model CLONE (mutating the shared clip would poison
          // every other variant's rename). Clone+rename+surgery are all
          // variant-deterministic, so one surgered set is cached per
          // variant and every instance shares it - registerClip skips
          // mutation on the flagged clips (was O(clips x tracks x frames)
          // per spawn, now once per variant per session).
          const renameRoot = gltf.animations.length === 0 && this.variant !== 'scout';
          const animations = variantClips(this.variant, clips, renameRoot);
          if (tmpl && !noTemplate) {await this.onTemplateClone({ scene, animations }, mann, knight, tmpl);}
          else {await this.onModelLoaded({ scene, animations }, mann, knight);}
          performance.mark(`load:modelSetupDone:${this.variant}`);
          resolve();
          if (gunmetal) {this.rearmAfterBake(url);}
        return; },
        (error): void => {
          // A dev-server restart (or any transient fetch failure) must not
          // kill the model for the whole session - an invisible player is
          // worse than a late one. Retry with backoff before giving up.
          if (this._disposed) { resolve(); return; }
          attempts += 1;
          if (attempts <= 4) {
            logger.warn(`Model load failed, retry ${attempts}/4`, error);
            setTimeout(attempt, 600 * attempts);
            return;
          }
          // Never terminal: past the fast budget, keep retrying on a slow
          // timer - a transient asset outage (dev-server restart, tab-wake
          // reseat) must not kill the mesh for the whole session. An
          // invisible player is the worst outcome in the game; a late one
          // is fine. Logged once, then quiet - the watchdog speaks if it
          // eventually succeeds, not every failure.
          // A rig absent from the deploy bundle (clean builds strip the
          // class_* GLBs) permanently 404s - retrying can't help, so swap
          // the variant once for a body the bundle always ships. This must
          // run BEFORE the slow watchdog or a missing rig retries forever.
          if (!fellBack && url.includes('/class_')) {
            fellBack = true;
            logger.warn('Rig missing from bundle, using fallback body', { variant: this.variant });
            (this as { variant: PlayerModelVariant }).variant = this.variant === 'polyart' ? 'knight' : 'mannequin';
            this.pose = new PoseControl(this.variant);
            const fbShoot = CLASS_BODY_SPEC[this.variant]?.anims?.['shoot'];
            this.pose.wantSpineLock = this.variant !== 'mannequin' && (!fbShoot || fbShoot.startsWith('UAL_'));
            // oxlint-disable-next-line promise/no-nesting -- executor forwards the fallback rig's load outcome
            this.load().then(resolve, reject).catch((): void => undefined);
            return;
          }
          if (attempts === 5) {logger.warn('Model load slow-retry watchdog engaged', { variant: this.variant });}
          setTimeout(attempt, 10_000);
          return;
        }
      ).catch((error): void => {
        // Never silent: a throw while BUILDING a body (before any clip is
        // registered and before it joins the scene) used to be swallowed
        // whole - the model simply never appeared and nothing was logged.
        // And never final: the fetch retry above can't catch a build-path
        // throw (atlas bake, clone, onModelLoaded), so without its own
        // retry the player stays invisible for the rest of the session -
        // the observed post-tab-wake reseat class. Shares the fetch
        // budget: 4 retries total, whatever failed.
        if (this._disposed) { resolve(); return; }
        attempts += 1;
        if (attempts <= 4) {
          logger.warn(`Model build failed, retry ${attempts}/4`, error);
          setTimeout(attempt, 600 * attempts);
          return;
        }
        if (attempts === 5) {logger.warn('Model build slow-retry watchdog engaged', { variant: this.variant });}
        setTimeout(attempt, 10_000);
      });
      });
      };
      attempt();
    });
  }

  private async onModelLoaded(gltf: { scene: THREE.Group; animations: THREE.AnimationClip[] }, mann: boolean, knight: boolean): Promise<void> {
    this.model = gltf.scene;
    await yieldFrame();

    // Log model bounding box for hitbox calibration. `precise` bakes
    // skinned vertices - quantized rigs (class_heavy's int16 attrs)
    // otherwise report the normalized attribute box (~±1) instead of
    // the posed size and the fit math explodes the model ~100x. The
    // skeleton has to be posed for the bake to mean anything.
    this.model.updateMatrixWorld(true);
    this.model.traverse((c): void => (c as THREE.SkinnedMesh).skeleton?.update());
    const box = new THREE.Box3().setFromObject(this.model, true);
    const size = box.getSize(new THREE.Vector3());
    const {min} = box;
    const {max} = box;
    logModelBox(size, min, max);

    // Enable shadow casting + grab aim/attachment bones
    this.model.traverse((child): void => this.prepareChild(child));
    performance.mark(`load:setup:prep:${this.variant}`);
    await this.processBodyGeometry(gltf);
    logger.debug(`Aim bones: ${this.pose.aimBoneNames()} | hand: ${this.handBone?.name ?? 'NONE'}`);

    // Scale and rotate to match our coordinate system
    // Model bounding box at scale 1.0: x: 3.2, y: 4.8, z: 3.2
    // At scale 0.5: x: 1.6, y: 2.4, z: 1.6
    // Hitbox: radius 0.8 (width 1.6), height 2.0
    // Scale factor 0.5 matches width, but model is taller (2.4 vs 2.0)
    // RobotExpressive.glb origin is at feet (y=0), not center
    const classBody = CLASS_BODY_SPEC[this.variant];
    this.fitModelScale(size, min);

    // First instance of a variant stashes a pristine clone of its finished
    // body as the template - every later spawn clones it and skips the
    // whole geometry pipeline (~580ms CPU per spawn measured). Materials
    // are deep-copied so live flash/tint mutations never reach the stash;
    // the copies are never rendered, they only feed ownMaterial cloning.
    // The stash predates attachGun deliberately: the gun is per-instance,
    // and a template carrying one would double-mount on every clone.
    if (!processedTemplates.has(this.variant) && !this._disposed) {
      const tclone = SkeletonUtils.clone(this.model!) as THREE.Group;
      tclone.traverse((o): void => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) {return;}
        mesh.material = Array.isArray(mesh.material)
          ? mesh.material.map((m): THREE.Material => m.clone())
          : mesh.material.clone();
      });
      processedTemplates.set(this.variant, {
        scene: tclone, modelScale: this.modelScale, feetOffsetY: this.feetOffsetY, lodGeoBuckets: this.lodGeoBuckets,
      });
    }

    // Procedural gun: bone-mounted on rigs whose bones match the
    // rendered body (mannequin/robot), socket-mounted on class bodies
    // whose armature frames don't (cyber's bones sit ~98 units off).
    if (this.handBone || classBody?.gunLocal) {this.attachGun();}
    else {logger.warn('GUN NOT ATTACHED - no hand bone or gun socket');}

    // No Y offset needed - model origin is already at feet

    // Mixer + clip table live in the anim controller. Mannequin clips
    // ARE the UAL clips natively - registerClip aliases them under the
    // UAL_ names the state map prefers so ANIM_NAMES resolves without a
    // retarget pass.
    await yieldFrame();
    this.anim.attach(this.model);
    performance.mark(`load:setup:attach:${this.variant}`);
    for (const clip of gltf.animations) {this.anim.registerClip(clip, mann, knight, this.rootMotionNodes());}
    performance.mark(`load:setup:clips:${this.variant}`);
    await yieldFrame();
    if (CLASS_BODY_SPEC[this.variant]) {this.anim.alignHipYaw();}
    // Any variant whose clips carry Pistol_Aim_* gets the masked layer -
    // mk() no-ops when the rig ships none (polyart, vexa). Mannequin gets
    // the torso mask too: its locomotion clips yield spine/head quats at
    // bake (same mask), so the aim pose owns the torso outright - no
    // residual stride roll swinging the muzzle.
    this.pose.buildAimLayer(this.anim.mixer!, this.anim.animations, mann || Boolean(RIG_MANIFEST[this.variant]?.aimMask));

    logger.debug('Loaded animations:', Array.from(this.anim.animations.keys()));

    this.snapshotRestPose();

    this.anim.markLoaded();

    // Retargeted UAL clips arrive async - a native clip plays until
    // they land, then the current state re-resolves onto the better
    // clip. Cached globally so only the first model pays the bake.
    // The mannequin binds UAL clips natively and the knight ships
    // its own set - neither pays a retarget pass.
    // Robot bakes the full UAL set; the mannequin bakes the KevDev
    // directional locomotion only (its UAL clips ship natively - the
    // variants filter in playerUal skips the artifact-prone UAL2 pass).
    // Knight/scifisoldier/polyart are native-only (their own rigs carry
    // their own clip sets). Cybersoldier ships zero clips - it bakes the
    // mannequin's state set AND the kevdev directionals; vexa bakes
    // kevdev locomotion under her native states.
    if ((RIG_MANIFEST[this.variant]?.sources.length ?? 0) > 0) {this.anim.retargetUAL();}
    // The time-sliced chain widened the leave-before-ready window - a
    // disposed model must never reach the scene.
    if (!this._disposed) {this.finishLoad();}
  }

  /** Template-adopt path: the clone arrives with geometry merged, bounds
   *  padded, materials pristine and scale/yaw baked - the whole
   *  processBodyGeometry chain is already done. What remains per instance
   *  is capture (bones, mesh lists, per-instance material clones) plus
   *  the mixer/clip/gun tail every animated body needs. */
  private async onTemplateClone(gltf: { scene: THREE.Group; animations: THREE.AnimationClip[] }, mann: boolean, knight: boolean, tmpl: ProcessedTemplate): Promise<void> {
    this.model = gltf.scene;
    this.modelScale = tmpl.modelScale;
    this.feetOffsetY = tmpl.feetOffsetY;
    this.lodGeoBuckets = tmpl.lodGeoBuckets;
    this.model.traverse((child): void => {
      if ((child as THREE.Bone).isBone) {this.captureBone(child);}
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) {return;}
      this.mats.prep(mesh, mann, this.mannRev);
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        const sk = mesh as THREE.SkinnedMesh;
        this.skinnedMeshes.push(sk);
        if ((sk.material as THREE.Material).userData?.atlasMat === true) {this.atlasParts.push(sk);}
      }
    });
    // Rim/flash registration the merge/blacken steps did on first process:
    // target the per-instance clones by their template-side names.
    if (ATLAS_BLACK) {
      const seen = new Set<THREE.Material>();
      for (const sm of this.skinnedMeshes) {
        const m = sm.material as THREE.Material;
        if (seen.has(m) || (sm.name !== 'atlas-body' && m.name !== 'atlas-black')) {continue;}
        seen.add(m);
        this.mats.extraRim.push(m);
        if (m instanceof THREE.MeshStandardMaterial) {this.mats.adopt(m);}
      }
    }
    this.computeDistalBones();
    const classBody = CLASS_BODY_SPEC[this.variant];
    if (this.handBone || classBody?.gunLocal) {this.attachGun();}
    await yieldFrame();
    this.anim.attach(this.model);
    for (const clip of gltf.animations) {this.anim.registerClip(clip, mann, knight, this.rootMotionNodes());}
    if (CLASS_BODY_SPEC[this.variant]) {this.anim.alignHipYaw();}
    this.pose.buildAimLayer(this.anim.mixer!, this.anim.animations, mann || Boolean(RIG_MANIFEST[this.variant]?.aimMask));
    this.snapshotRestPose();
    this.anim.markLoaded();
    if ((RIG_MANIFEST[this.variant]?.sources.length ?? 0) > 0) {this.anim.retargetUAL();}
    if (!this._disposed) {this.finishLoad();}
  }

  /** Geometry surgery half of the setup chain: skeleton dedupe, vertexize,
   *  part merges. Time-sliced between stages - the model is invisible until
   *  finishLoad, so intermediate states never render. */
  private async processBodyGeometry(gltf: { scene: THREE.Group; animations: THREE.AnimationClip[] }): Promise<void> {
    // CPU-time attribution per stage - the wall-clock phase marks smear
    // across time-sliced interleaving, these sums measure the work itself.
    const t0 = performance.now();
    await yieldFrame();
    this.consolidateMultiMaterialParts();
    this.shareDrivenSkeleton(gltf.animations);
    this.unifySkeletons();
    performance.mark(`load:setup:skeleton:${this.variant}`);
    const tSkel = performance.now();
    await yieldFrame();
    this.vertexizeBody();
    performance.mark(`load:setup:vertexize:${this.variant}`);
    const tVert = performance.now();
    await yieldFrame();
    this.mergeSkinnedParts();
    performance.mark(`load:setup:skinned:${this.variant}`);
    const tSkin = performance.now();
    await yieldFrame();
    await this.mergeAtlasParts(gltf.animations);
    performance.mark(`load:setup:atlas:${this.variant}`);
    const tAtlas = performance.now();
    await yieldFrame();
    if (ATLAS_BLACK) {this.blackenAtlas();}
    this.computeDistalBones();
    const tEnd = performance.now();
    pipeCpu.skeleton += tSkel - t0; pipeCpu.vertexize += tVert - tSkel;
    pipeCpu.skinned += tSkin - tVert; pipeCpu.atlas += tAtlas - tSkin;
    pipeCpu.tail += tEnd - tAtlas; pipeCpu.instances += 1;
    // Model may finish loading while a far-LOD swap is already armed -
    // the freshly captured skinnedMeshes need the swap applied now.
    if (this.lodCtl.lod === 1) {this.lodCtl.apply();}
  }

  private finishLoad(): void {
    // Compile-before-reveal: the model enters the scene hidden and its
    // programs compile in parallel (KHR completion polling overlaps the
    // next frames instead of blocking the first visible one). Revealed
    // the moment compilation resolves, capped at 150ms so a slow driver
    // never leaves a playable-but-invisible body. Before this, a late-
    // joining rig's first visible frame block-compiled every variant -
    // the post-veil 200-400ms storms measured on prod, always landing
    // in the worst possible window (the player's opening seconds).
    const model = this.model!;
    this.scene.add(model);
    // The compile-below-reveal span is tracked separately (pendingSpawn,
    // incremented inside compileAtSpawn) - the LOAD span ends here.
    this.releaseVeil();
    let revealed = false;
    const reveal = (): void => {
      if (revealed) {return;}
      revealed = true;
      if (!this._disposed) {model.visible = true;}
    };
    // compile() SKIPS invisible subtrees - hiding first would compile
    // nothing. The compile issue call is synchronous: visible flips true
    // and back false inside the same task, so no frame ever draws the
    // hidden model, yet every program got issued. Reveal lands when the
    // parallel-link poll completes (or the cap fires).
    model.visible = true;
    // Force every descendant mesh visible for the issue call: hulls and
    // state-variant shells sit visible=false until team/state flips, and
    // compile() skips invisible subtrees - they are exactly the variants
    // that storm post-veil otherwise. All synchronous inside one task,
    // so no frame ever draws the forced state.
    const hidden: THREE.Object3D[] = [];
    model.traverse((o): void => {
      if ((o as THREE.Mesh).isMesh && !o.visible) {o.visible = true; hidden.push(o);}
    });
    let issued = false;
    try {
      compileAtSpawn(model, this.scene, reveal);
      issued = compileHookActive();
    } catch { /* lazy compile fallback */ }
    for (const o of hidden) {o.visible = false;}
    model.visible = false;
    if (!issued) {reveal(); return;}
    setTimeout(reveal, 150);
    if (this._detached) {this.scene.remove(this.model!);}
    logger.debug('MODEL ADDED to scene', { children: this.scene.children.length });

    // Collider gizmo (wireframe capsule for hitbox visualization) -
    // playerCollider.ts builds it against the FULL visual scale so
    // setScale() can't inflate the wire past the real sim capsule.
    this.collider.attach(this.model!, this.modelScale * this._visScale, this.feetOffsetY);

    this.replayTeamMarks();
  }

  /** Team marks requested before the GLB landed (offline bots) - now
   *  that hulls/rim have meshes to ride, replay them once. */
  private replayTeamMarks(): void {
    if (this.pendingOutline !== undefined) {const h = this.pendingOutline; this.pendingOutline = undefined; this.setOutline(h);}
    if (this.pendingRim !== undefined) {const r = this.pendingRim; this.pendingRim = undefined; this.setRim(r);}
  }

  // Per-node load prep: mesh shadows/frustum fix + flash material capture,
  // then rig-bone capture (aim chain, hand grip, foot-snap helpers).
  private prepareChild(child: THREE.Object3D): void {
    if (child instanceof THREE.Mesh) {this.prepareMesh(child);}
    if ((child as THREE.Bone).isBone) {this.captureBone(child);}
  }

  private skinnedMeshes: THREE.SkinnedMesh[] = [];
  private readonly _bbMin = new THREE.Vector3();
  /** merged-mesh i → original part indices - remapLod merges the lod1
   *  geo list into the same buckets so the swap stays aligned. */
  private lodGeoBuckets: number[][] | null = null;
  private readonly lodCtl = new PlayerModelLod(this.skinnedMeshes,
    () => loadGlbOrMain(mkGltfLoader(), assetUrl(RIG_MANIFEST[this.variant].lodUrl!)).then((g): THREE.BufferGeometry<THREE.NormalBufferAttributes, THREE.BufferGeometryEventMap>[] => {
      const geos: THREE.BufferGeometry[] = [];
      g.scene.traverse((o): void => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) {geos.push(smoothShade((o as THREE.SkinnedMesh).geometry));}
      });
      return geos;
    }),
    (gs) => this.mergedLodGeos(gs));

  /** setScale() multiplier on top of the rig fit - the collider gizmo
   *  divides by this too so the debug wire stays at the sim capsule. */
  private _visScale = 1;
  /** Re-size the debug gizmo to the class hit capsule - the gizmo was
   *  built from the generic constants and never matched light/heavy sim
   *  capsules. */
  setColliderCapsule(cap: { height: number; half: number; radius: number }): void {
    this.collider.setCapsule(cap, this.modelScale * this._visScale, this.feetOffsetY);
  }

  /** Distant remotes shouldn't pay the skinned shadow-pass vertex cost -
   *  nobody reads a 200m figure's cast shadow. */
  setCastShadow(on: boolean): void {
    for (const m of this.skinnedMeshes) {m.castShadow = on;}
  }

  // Progressive bone LOD (distal-bone freeze + far-clip track filtering)
  // lives in playerDistal.ts - the bone census feeds it, the action swap
  // on freeze comes back through setDistalFrozen.
  readonly distal = new PlayerDistal(); // public - PlayerAnim host surface

  setBonesFrozen(frozen: boolean): void {
    this.distal.setBonesFrozen(frozen);
    // Do NOT touch this.model.matrixWorldAutoUpdate: freezing the root
    // strand also freezes position tracking (setPosition writes
    // model.position, but matrixWorld never recomposes - the mesh keeps
    // rendering where it froze, and its stale bounds keep it
    // frustum-culled even after the player runs back onscreen). The
    // mixer skip upstream already removes the anim cost.
  }

  /** class_heavy-style GLBs ship each body part bound to its OWN copy of
   *  the same armature (5 skins × 57 identically-named joints). The
   *  mixer's PropertyBinding resolves duplicate node names to the first
   *  DFS match, so only one armature animates - the other parts render
   *  frozen bind-pose copies stacked on the driven body (the "magenta
   *  blob" + model-offset sink). Joint order is identical across the
   *  copies, so rebind every part's Skeleton to the driven armature's
   *  bone NODES while keeping each part's own inverse bind matrices. */
  private shareDrivenSkeleton(clips: THREE.AnimationClip[]): void {
    if (!this.model || this.skinnedMeshes.length < 2) {return;}
    // A track name's root node resolves to the first DFS match - find
    // that node, then the skeleton that owns it is the driven armature.
    const trackNode = clips.flatMap((c): string[] => c.tracks.map((t): string => t.name.split('.')[0]!)).find((n): boolean => Boolean(n));
    let drivenBone: THREE.Object3D | undefined;
    if (trackNode) {
      this.model.traverse((c): void => { if (!drivenBone && c.name === trackNode) {drivenBone = c;} });
    }
    const donor = drivenBone
      ? this.skinnedMeshes.find((sm): boolean => sm.skeleton.bones.includes(drivenBone as THREE.Bone))
      : undefined;
    const {bones} = (donor ?? this.skinnedMeshes[0]!).skeleton;
    for (const sm of this.skinnedMeshes) {
      if (sm.skeleton.bones === bones) {continue;}
      // Different rig (names or count differ) - not a duplicate copy.
      if (sm.skeleton.bones.length !== bones.length
        || sm.skeleton.bones.some((b, i): boolean => b.name !== bones[i]!.name)) {continue;}
      sm.bind(new THREE.Skeleton(bones, sm.skeleton.boneInverses), sm.bindMatrix);
    }
  }

  /** Every skinned PART is its own draw call sharing one skeleton -
   *  5-10 parts per remote ≈ most of the scene's draw mass. Merge parts
   *  that share material + bindMatrix + parent + local transform into
   *  one SkinnedMesh per bucket; anything that doesn't match stays
   *  unmerged rather than risk a visual diff. Same verts, same skin -
   *  fewer submissions. */
  /** Class GLBs ship each primitive with its own skin - N identical bone
   *  sets per body means N skeleton.update passes per render frame and
   *  parts can never merge (skeleton is a bucket key). When every part's
   *  joint array is the same names in the same order, one Skeleton serves
   *  them all - bind matrices are per-mesh and preserved. Runs before
   *  mergeSkinnedParts so same-material parts can now collapse. */
  private unifySkeletons(): void {
    const parts = this.skinnedMeshes;
    if (parts.length < 2) {return;}
    const primary = parts[0]!.skeleton;
    if (!primary) {return;}
    const jointKey = primary.bones.map((b): string => b.name).join('|');
    for (const sm of parts.slice(1)) {
      if (!sm.skeleton || sm.skeleton === primary) {continue;}
      if (sm.skeleton.bones.map((b): string => b.name).join('|') === jointKey) {
        sm.bind(primary, sm.bindMatrix);
      }
    }
  }

  /** Color/rough/metal-only parts vertexize onto ONE shared-per-model
   *  material, then mergeSkinnedParts collapses them into a single draw.
   *  Parts with real material differences (maps, transparency, vertex
   *  colors) stay on their own materials and merge as before. */
  private readonly atlasParts: THREE.SkinnedMesh[] = [];

  private vertexizeBody(): void {
    // mannequin's lod1 swap replaces geometry wholesale - the swapped-in
    // geos wouldn't carry the extra attributes, so it stays split.
    if (this.variant === 'mannequin') {return;}
    const am = makeAtlasMat();
    let any = false;
    for (const sm of this.skinnedMeshes) {
      const m = sm.material as THREE.MeshStandardMaterial;
      if (!m?.isMeshStandardMaterial || m.map || m.normalMap || m.emissiveMap
        || m.aoMap || m.roughnessMap || m.metalnessMap || m.transparent || m.vertexColors) {continue;}
      vertexizeGeo(sm.geometry, m);
      const base = sm.userData.baseGeo as THREE.BufferGeometry | undefined;
      if (base) {vertexizeGeo(base, m);}
      sm.material = am;
      this.atlasParts.push(sm);
      any = true;
    }
    // Register so flash/rim/dispose reach the shared clone - tint itself
    // is attr-side (setTeamTint below), mats skips it via userData.atlasMat.
    if (any) {this.mats.adopt(am);}
  }

  /** Cross-parent merge for atlas parts: class rigs parent armor pieces
   *  under named bone-empties (anklel/elbowl/mohawk) - static attachment
   *  nodes, the skeleton does the actual animating. Merge under the
   *  parts' deepest COMMON ancestor (usually the GLB root, e.g.
   *  'brawler' - it may itself be animated; the merged mesh rides it).
   *  Each part's transform relative to that anchor is constant and
   *  bakes into the merged geometry; binding to the anchor's world
   *  matrix reproduces the original vertex path exactly
   *  (A(t)×A(0)⁻¹×ΣboneMat×B×v with B=A₀, geo' = A₀⁻¹×T_i×v → identical).
   *  Guard: a part whose chain contains an ANIMATED node strictly
   *  between it and the anchor stays split - its transform isn't
   *  constant. */
  private async mergeAtlasParts(animations: THREE.AnimationClip[]): Promise<void> {
    const parts = this.skinnedMeshes.filter((sm): boolean => (sm.material as THREE.Material).userData.atlasMat === true);
    // ?noatlas - debug bypass: keep per-part skinned draws to isolate
    // merge regressions (invisible-bodies class) without a revert.
    if (parts.length < 2 || !this.model || globalThis.location?.search.includes('noatlas')) {return;}
    this.model.updateMatrixWorld(true);
    const scope = resolveMergeScope(animations, parts);
    if (!scope) {return;}
    const {anchor, consumed} = scope;
    const A = anchor.matrixWorld.clone();
    const Ainv = A.clone().invert();
    const T = new THREE.Matrix4();
    let merged = _atlasGeoCache.get(this.variant)?.clone();
    if (merged) {this.ownedBodyGeos.push(merged);} // the clone is ours; the cache original is not
    if (!merged) {
      merged = await this.bakeAtlasGeometry(parts, consumed, Ainv);
      if (!merged) {return;}
    }
    const cached = _atlasGeoCache.get(this.variant)!;
    merged.userData.authColor = cached.userData.authColor;
    merged.userData.tintMask = cached.userData.tintMask;
    const mmMat = pickAtlasMaterial(parts);
    const mm = new THREE.SkinnedMesh(merged, mmMat);
    if (ATLAS_BLACK) {this.mats.extraRim.push(mm.material as THREE.Material);} // rim/fresnel patch reach
    if (ATLAS_BLACK && mm.material instanceof THREE.MeshStandardMaterial) {this.mats.adopt(mm.material);} // damageFlash reach
    mm.name = 'atlas-body';
    mm.castShadow = parts[0]!.castShadow;
    mm.receiveShadow = parts[0]!.receiveShadow;
    mm.frustumCulled = parts[0]!.frustumCulled;
    anchor.add(mm);
    // Parts were bound model-locally at GLB load (bindMatrix_i = L_i =
    // M·T_i), before the remote's world transform existed - binding the
    // merge with A(0) bakes the spawn transform in twice and smears the
    // body into a slab. M = L_0·T_0⁻¹ reproduces every part's original
    // skinVertex: A(0) cancels between bake and bind.
    const M = parts[0]!.bindMatrix.clone()
      .multiply(T.copy(Ainv).multiply(parts[0]!.matrixWorld).invert());
    mm.bind(parts[0]!.skeleton, M);
    // Texture-sheet path: the bake shipped {v}.webp (ao-albedo+wear) and
    // {v}_fx.webp (grime/edge/tint) on the geometry's userData - pin them
    // where enhanceWeaponMaterial's hooks already look. Absent = vertex
    // attrs carry everything, nothing changes.
    pinSheetTextures(mm.material as THREE.MeshLambertMaterial, merged);
    // Wear bake already ran inside the geo-cache build - the cached
    // clone carries it; per-model cost is just the material hook.
    // ATLAS_BLACK skips it too - its fbm wear/grime is the granite speckle.
    if (!ATLAS_BLACK) {enhanceWeaponMaterial(mm.material as THREE.MeshStandardMaterial);}
    cheapSkinnedBounds(mm);
    for (const sm of consumed) {sm.removeFromParent();}
    const rigid = this.foldRigidAccessories(animations, parts[0]!.skeleton, anchor, Ainv, A);
    const kept = this.skinnedMeshes.filter((sm): boolean => !consumed.has(sm));
    this.skinnedMeshes.length = 0; // shared reference with PlayerModelLod - mutate in place
    this.skinnedMeshes.push(...kept, mm, ...rigid);
    this.atlasParts.length = 0;
    this.atlasParts.push(mm);
    this.invalidateHulls(); // consumed meshes carried the hull clones
  }

  /** First-bake of the merged atlas geometry for this variant: anchor-
   *  local bake of every consumed part, winding fix for mirrored parts,
   *  authColor/tintMask rebuild, the wear bake (pre-stash so the cached
   *  clone carries it), then stash. */
  private async bakeAtlasGeometry(parts: THREE.SkinnedMesh[], consumed: Set<THREE.SkinnedMesh>, Ainv: THREE.Matrix4): Promise<THREE.BufferGeometry | undefined> {
    const T = new THREE.Matrix4();
    const geos: THREE.BufferGeometry[] = [];
    const geosSrc: THREE.BufferGeometry[] = [];
    for (const sm of consumed) {
      const g = denormGeo(sm.geometry.clone());
      g.applyMatrix4(T.copy(Ainv).multiply(sm.matrixWorld));
      // Mirrored parts (negative determinant) keep inward normals after
      // applyMatrix4 - the winding flips, not the vectors. Flip tris.
      if (T.determinant() < 0) {mirrorFlip(g);}
      geos.push(g);
      geosSrc.push(sm.geometry);
    }
    if (geos.length < 2) {return undefined;}
    const merged = mergeGeometries(geos, false) ?? undefined;
    geos.forEach((g): void => g.dispose()); // merge copies - the inputs are dead weight
    if (!merged) {return undefined;}
    // Rebuild authColor/tintMask across the merge for setTeamTint.
    const {auth, mask} = rebuildTintAttrs(merged, geosSrc);
    merged.userData.authColor = auth;
    merged.userData.tintMask = mask;
    // Same wear bake the weapons get - run it HERE, pre-stash, so the
    // cached clone carries baked attrs and a second player of this
    // variant pays zero bake (was re-baking per model = seconds each).
    if (!ATLAS_BLACK) {await bakeBodyAO(merged, parts[0]!.material as THREE.Material, auth);}
    const stashed = merged.clone();
    stashed.userData.authColor = auth; // clone()'s userData copy mangles Float32Arrays
    stashed.userData.tintMask = mask;
    _atlasGeoCache.set(this.variant, stashed);
    return merged;
  }

  /** Rigid accessories are non-skinned meshes parented under a skeleton
   *  bone (mohawk, pouches - ~7 meshes/remote, the last big draw bucket
   *  in the census). A rigid child of bone B is identical to a skinned
   *  part with weight 1.0 to B: bake B.bindWorld⁻¹×meshWorld into the
   *  verts, stamp skinIndex=B, and it rides the skeleton exactly like
   *  the rigid node did. Buckets stay per-material so Lambert keeps its
   *  own shading and tint/flash tracking keeps its material identity. */
  private foldRigidAccessories(animations: THREE.AnimationClip[], skeleton: THREE.Skeleton,
      anchor: THREE.Object3D, Ainv: THREE.Matrix4, A: THREE.Matrix4): THREE.SkinnedMesh[] {
    if (!this.model || globalThis.location?.search.includes('norigid')) {return [];}
    const animated = new Set<string>();
    for (const clip of animations) {
      for (const t of clip.tracks) {animated.add(t.name.split('.')[0]!);}
    }
    const boneSet = new Set<THREE.Object3D>(skeleton.bones);
    const boneIndex = new Map<THREE.Object3D, number>();
    skeleton.bones.forEach((b, i): void => {boneIndex.set(b, i);});
    // Bone lookup by name too - GLB part parents are often empty nodes
    // sharing the bone's name rather than the Bone instance itself.
    const boneByName = new Map<string, { bone: THREE.Bone; idx: number }>();
    skeleton.bones.forEach((b, i): void => {if (!boneByName.has(b.name)) {boneByName.set(b.name, { bone: b, idx: i });}});
    const consumed: THREE.Mesh[] = [];
    const buckets = new Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[] }>();
    const T = new THREE.Matrix4();
    const foldCtx = { boneSet, boneByName, boneIndex, animated, buckets, consumed, T, Ainv, skeleton, model: this.model };
    this.model.traverse((o): void => { foldOneRigid(o as THREE.Mesh, foldCtx); });
    const out: THREE.SkinnedMesh[] = [];
    for (const { mat, geos } of buckets.values()) {
      const merged = mergeGeometries(geos, false);
      geos.forEach((g): void => g.dispose()); // cloned bake inputs - dead post-merge
      if (!merged) {continue;}
      this.ownedBodyGeos.push(merged);
      const rm = new THREE.SkinnedMesh(merged, mat);
      rm.name = 'rigid-parts';
      rm.castShadow = true;
      anchor.add(rm);
      rm.bind(skeleton, A.clone());
      cheapSkinnedBounds(rm);
      out.push(rm);
    }
    for (const rm of consumed) {rm.removeFromParent();}
    return out;
  }

  private consolidateMultiMaterialParts(): void {
    if (!this.model) {return;}
    this.model.traverse((o): void => { consolidateMultiMaterialMesh(o as THREE.Mesh); });
  }

  private expandMultiMaterialSkinned(): void {
    const expanded = expandMultiMaterialSkinnedParts(this.skinnedMeshes);
    if (!expanded) {return;}
    this.skinnedMeshes.length = 0;
    this.skinnedMeshes.push(...expanded);
  }

  private mergeSkinnedParts(): void {
    this.expandMultiMaterialSkinned();
    const parts = this.skinnedMeshes;
    if (parts.length < 2) {return;}
    const buckets = new Map<string, THREE.SkinnedMesh[]>();
    for (const sm of parts) {
      const key = mergeKey(sm);
      if (!key) {return;} // multi-material part - leave the whole model split
      let b = buckets.get(key);
      if (!b) {buckets.set(key, b = []);}
      b.push(sm);
    }
    if (buckets.size === parts.length) {return;} // nothing shares - merge would save nothing
    // Plan every bucket first - a mid-merge attribute failure aborts
    // before any part leaves the scene.
    const merged: THREE.SkinnedMesh[] = [];
    const geoBuckets: number[][] = [];
    const detach: THREE.SkinnedMesh[] = [];
    for (const grp of buckets.values()) {
      if (grp.length === 1) {
        merged.push(grp[0]!);
        geoBuckets.push([parts.indexOf(grp[0]!)]);
        continue;
      }
      const mm = planBucketMerge(grp);
      if (!mm) {return;} // attribute mismatch - keep the whole model split
      merged.push(mm);
      detach.push(...grp);
      geoBuckets.push(grp.map((s): number => parts.indexOf(s)));
    }
    // All buckets planned - swap the graph in one shot.
    for (const mm of merged) {
      if (mm.name.startsWith('merged:')) {
        (mm.userData.srcParent as THREE.Object3D | null)?.add(mm);
        delete mm.userData.srcParent;
      }
    }
    for (const s of detach) {s.removeFromParent();}
    this.skinnedMeshes.length = 0;
    this.skinnedMeshes.push(...merged);
    this.lodGeoBuckets = geoBuckets;
    this.invalidateHulls(); // the swap removed the meshes hulls ride
  }

  /** remapLod hook - merges the lod1 geo list into the same material
   *  buckets mergeSkinnedParts produced. Identity until buckets exist. */
  private mergedLodGeos(gs: THREE.BufferGeometry[]): THREE.BufferGeometry[] {
    const b = this.lodGeoBuckets;
    if (!b) {return gs;}
    return b.map((idxs): THREE.BufferGeometry => {
      if (idxs.length === 1) {return gs[idxs[0]!]!;}
      const merged = mergeGeometries(idxs.map((i): THREE.BufferGeometry => gs[i]!), false);
      return merged ?? gs[idxs[0]!]!;
    });
  }

  private computeDistalBones(): void {
    this.distal.compute([this.handBone ?? undefined, ...this.pose.keyBones()], this.model);
    // Model may finish loading while a far LOD is already armed.
    if (this.distal.frozen) {this.setDistalFrozen(true);}
  }

  setDistalFrozen(frozen: boolean): void {
    const next = this.distal.setFrozen(frozen, { action: this.anim.currentAction && this.anim.currentClipName ? this.anim.currentAction : null }, this.anim.mixer!);
    if (next) {this.anim.currentAction = next;}
  }

  /** Far-LOD swap: mannequin_lod1.glb is the same rig decimated ~80% -
   *  geometry carries the skin weights, so swapping geo alone keeps the
   *  pose. The skeleton/mixer is untouched. Only exists for 'mannequin'. */
  setLod(level: 0 | 1): void {
    // The decimated rig is mannequin-only - LOD-swapping it onto a class
    // body would graft mannequin geometry onto a foreign skeleton.
    if (this.variant !== 'mannequin') {return;}
    this.lodCtl.set(level);
  }

  // Mannequin reskin, per-instance material clones (a flash mutating a
  // shared GLB material would light up the whole fleet), emissive
  // capture, and the debug wireframe set live in playerMats.ts.
  private readonly mats = new PlayerMats();

  private prepareMesh(child: THREE.Mesh): void {
      child.castShadow = true;
      child.receiveShadow = true;
      child.geometry = smoothShade(child.geometry);
      // Reskin + per-instance clone + emissive capture - playerMats.ts
      this.mats.prep(child, this.variant === 'mannequin', this.mannRev);
      // SkinnedMesh bind-pose bounds don't track bone-driven verts -
      // wrong bounds get it frustum-culled when it shouldn't be. Take
      // the bind-pose sphere (a plain buffer scan - the skinned bake
      // walks every vert through every bone) and pad for anim travel
      // so culling can come back on.
      if ((child as THREE.SkinnedMesh).isSkinnedMesh) {
        const sk = child as THREE.SkinnedMesh;
        this.skinnedMeshes.push(sk);
        cheapSkinnedBounds(sk);
      }
    }

  /** Variants whose parts never got the atlasMat flag keep their authored
   *  textures post-merge - blacken every skinned mesh so the silhouette
   *  rule holds on ALL bodies, merged or not. */
  private blackenAtlas(): void {
    const black = ATLAS_BLACK_LIT
      ? new THREE.MeshStandardMaterial({ color: 0x33_33_33, roughness: 1, metalness: 0, name: 'atlas-black' })
      : new THREE.MeshBasicMaterial({ color: 0x00_00_00, name: 'atlas-black' });
    this.mats.extraRim.push(black); // rim patch skips non-Standard mats - lit black rides extraRim
    if (black instanceof THREE.MeshStandardMaterial) {this.mats.adopt(black);} // damageFlash reach
    for (const sm of this.skinnedMeshes) {
      if ((sm.material as THREE.Material).userData.atlasMat !== true && sm.name !== 'atlas-body') {sm.material = black;}
    }
    black.userData.atlasMat = true;
  }

  /** Class bodies fit their capsule eye height - the body IS the class
   *  silhouette. Some rigs don't author their origin at the feet -
   *  setPosition re-lands the mesh's lowest point on the logical feet
   *  each frame. */
  private fitModelScale(size: THREE.Vector3, min: THREE.Vector3): void {
    const rig = RIG_MANIFEST[this.variant];
    const scale = rig?.fitH === undefined ? (rig?.fixedScale ?? 0.5) : rig.fitH / size.y;
    this.model!.scale.setScalar(scale);
    this.model!.rotation.y = rig?.yaw ?? Math.PI; // Face forward
    this.modelScale = scale;
    this.feetOffsetY = -min.y * this.modelScale;
    this.model!.position.y = this.feetOffsetY;
  }

  /** Rest-pose snapshot - local TRS per bone while nothing has driven
   *  them yet. skeleton.pose() can't be trusted on rewritten skins
   *  (its boneInverses live in the donor's bind frame); this restores
   *  the authored T-pose in local space, frame-agnostic. */
  private snapshotRestPose(): void {
    this._restPose = new Map();
    this.model!.traverse((c): void => {
      if ((c as THREE.Bone).isBone) {
        this._restPose!.set(c as THREE.Bone, { p: c.position.clone(), q: c.quaternion.clone(), s: c.scale.clone() });
      }
    });
  }

  // Name-based since the model also has same-named plain nodes; only real
  // Bones qualify. Mannequin bones are DEF-* (normBone-stripped compare).
  private captureBone(child: THREE.Object3D): void {
    this.distal.captureBone(child as THREE.Bone);
    const nb = normBone(child.name);
    if (!this.handBone && isGripBoneR(child.name, nb)) {this.handBone = child as THREE.Bone;}
    if (!this.handBoneL && isGripBoneL(child.name, nb)) {this.handBoneL = child as THREE.Bone;}
    const mbn = RIG_MANIFEST[this.variant]?.mount?.bone;
    if (mbn && nb === mbn) {this.mountBone = child as THREE.Bone;}
    this.pose.captureBone(child, nb);
    if (child.name === 'FootL' || child.name === 'FootR') {this.pose.captureFootBone(child, this.model!);}
  }

  // Procedural gun in the right hand - follows every animation.
  // The gun group/mount/follow all live in playerGun.ts; this wrapper
  // only decides whether a mount exists and sets the pose flags the
  // mount choice implies.
  private attachGun(): void {
    const classGun = CLASS_BODY_SPEC[this.variant]?.gunLocal;
    const handBone = this.mountBone ?? this.handBone;
    if (!handBone && !classGun) {return;}
    // Socket rigs without native armed anims get the canned grip pose;
    // `armedHold` extends it to rigs whose own clips carry low-ready
    // (scifisoldier's *_Rifle set) but should ride the hip-fire grip in
    // every state - including through Fire_* oneshots.
    const armedHold = Boolean(RIG_MANIFEST[this.variant]?.armedHold);
    this.pose.wantHoldPose = (armedHold || !CLASS_BODY_SPEC[this.variant]?.anims) && Boolean(handBone);
    this.pose.holdShoots = armedHold;
    this.pose.holdIdle = Boolean(RIG_MANIFEST[this.variant]?.idleHold) && Boolean(handBone);
    // Aim-pin rigs hold the same gripped torso through ground loco -
    // the aim layer already owns the masked quats, this pins what the
    // loco clip still sways.
    this.pose.lockLocoTorso = Boolean(RIG_MANIFEST[this.variant]?.mount?.aimPin);
    this.gunCtl.attach({
      handBone, handBoneL: this.handBoneL,
      mount: RIG_MANIFEST[this.variant]?.mount,
      model: this.model!, modelScale: this.modelScale, feetOffsetY: this.feetOffsetY,
      classGun,
    });
  }

  // Nodes above the hips that authored rigs animate as root motion -
  // computed from the loaded hierarchy once per model.
  private _rootMotionNodes: Set<string> | null = null;

  private rootMotionNodes(): Set<string> {
    if (!this._rootMotionNodes) {
      this._rootMotionNodes = this.model ? computeRootMotionNodes(this.model) : new Set();
    }
    return this._rootMotionNodes;
  }

  // The whole clip-drive surface delegates to playerAnim.ts - signatures
  // preserved for PlayerVisuals/remoteAnim/gunlab/posedump callers.
  playAnimation(name: string, startPhase = 0): void { this.anim.playAnimation(name, startPhase); }

  setLocomotionVector(fwd: number, side: number): boolean { return this.anim.setLocomotionVector(fwd, side); }

  setLocomotionReversed(rev: boolean): void { this.anim.setLocomotionReversed(rev); }

  get animationState(): AnimationState { return this.anim.currentState; }

  setAnimationState(state: AnimationState): void { this.anim.setAnimationState(state); }

  forceAnimationState(state: AnimationState, keepPhase = false): void { this._bindHeld = false; this.anim.forceAnimationState(state, keepPhase); }

  /** Snap every bone back to the authored rest pose - the rig's T-pose.
   *  Held: update() keeps re-posing the skeleton until a clip runs again. */
  private _bindHeld = false;
  private _restPose: Map<THREE.Bone, { p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3 }> | null = null;
  setBindPose(): void {
    this._bindHeld = true;
    this.anim.mixer?.stopAllAction();
    if (this._restPose) {
      for (const [b, r] of this._restPose) {
        b.position.copy(r.p); b.quaternion.copy(r.q); b.scale.copy(r.s);
      }
      this.model?.updateMatrixWorld(true);
    }
  }

  update(dt: number): void {
    if (this._bindHeld) {
      if (this._restPose) {
        for (const [b, r] of this._restPose) {
          b.position.copy(r.p); b.quaternion.copy(r.q); b.scale.copy(r.s);
        }
        this.model?.updateMatrixWorld(true);
      }
      this.gunCtl.follow(dt, this.model, this.modelScale, this.handBoneL, this.pose.aimPitch);
      this.fx.tick(dt);
      return;
    }
    this.anim.tick(dt);
    this.gunCtl.follow(dt, this.model, this.modelScale, this.handBoneL, this.pose.aimPitch);
    this.fx.tick(dt);
    this.auditStretch(dt);
  }

  // Stretch canary - the exploded-rig bug smears verts between bones that
  // should sit ~2m apart; visAudit only samples at dump time, so a
  // transient mid-clip stretch never lands in the paste. Every 0.5s
  // (staggered per model) measure the skeleton's max world-space spread -
  // >8m on a ≤2.8m body is impossible geometry. glitch() records the
  // variant + clip + state so the Alt+Q glitch census names the
  // animation that did it.
  private stretchAt = Math.random() * 2;
  /** Posed-vertex floor for one skinned mesh, in world Y. Measures VERTEX
   *  bounds, not bones - rigs park utility bones (weapon/headgear anchors)
   *  meters off the body at bind pose; verts are what markers register
   *  against. Strided 1-in-4 bake: the full computeBoundingBox walks every
   *  vert through applyBoneTransform (~7% of a throttled profile at this
   *  cadence x fleet) - a canary doesn't need exact bounds. */
  private scanMeshFloor(sm: THREE.SkinnedMesh): number {
    const pos = sm.geometry.getAttribute('position');
    const weights = sm.geometry.getAttribute('skinWeight');
    let minY = Infinity;
    for (let i = 0; i < pos.count; i += 4) {
      // Unweighted verts (folded accessories, zero-weight pads in the
      // merged atlas) don't follow the skeleton - applyBoneTransform
      // lands them at the mesh origin and reads as a phantom -200m sink.
      if (weights && weights.getX(i) + weights.getY(i) + weights.getZ(i) + weights.getW(i) < 0.01) {continue;}
      // applyBoneTransform reads the target as the BIND position -
      // without loading vertex i first it skins the previous iteration's
      // leftover vector and the whole sink/rise readout is garbage
      // (the -46m brawler Jump_2 phantom in the glitch census).
      sm.applyBoneTransform(i, this._bbMin.fromBufferAttribute(pos, i));
      if (this._bbMin.y < minY) {minY = this._bbMin.y;}
    }
    if (!Number.isFinite(minY)) {return Infinity;}
    return this._bbMin.set(0, minY, 0).applyMatrix4(sm.matrixWorld).y;
  }

  /** Per-skeleton max bone-pair spread, not pooled: duplicate-armature
   *  rigs (polyart ships 5) park their unused skeletons at bind pose far
   *  from the driven one - cross-skeleton distance reads as stretch
   *  without a single vert moving. */
  private static meshBoneSpread(sm: THREE.SkinnedMesh): { max: number; i: number; j: number } {
    const {bones} = sm.skeleton;
    let max = 0, mi = -1, mj = -1;
    for (let i = 0; i < bones.length; i += 1) {
      const a = bones[i].matrixWorld.elements;
      for (let j = i + 1; j < bones.length; j += 1) {
        const b = bones[j].matrixWorld.elements;
        const dx = a[12] - b[12], dy = a[13] - b[13], dz = a[14] - b[14];
        const d = dx * dx + dy * dy + dz * dz;
        if (d > max) { max = d; mi = i; mj = j; }
      }
    }
    return { max, i: mi, j: mj };
  }

  /** Sink/rise canary - HUD markers aim at the logical capsule (feet +
   *  head room), so a clip that drags the skeleton off the collider
   *  reads as "marker at his feet" (mesh floated up) or "marker over
   *  nothing" (mesh sank). Bones sit inside the mesh surface, so flag
   *  only past a margin animation bob can't reach (~0.6m). */
  private sinkCanary(minBoneY: number, minMesh: THREE.SkinnedMesh | undefined): void {
    // World-space compare - previews nest models under transformed
    // proxies, so the parent-local position.y isn't the world's feet.
    const feetY = this._bbMin.set(0, -this.feetOffsetY, 0).applyMatrix4(this.model!.matrixWorld).y;
    const off = minBoneY - feetY;
    // Oneshot clips ARE designed displacement - Hit_Chest rocks the rig
    // ~0.8m back, Death slides the corpse, Pistol_Shoot's draw drops the
    // scout ~1.6m. That motion is the clip, not a float bug - gate on
    // clip membership, not state (a 'shoot' state's clip is a oneshot).
    // Crossfades get the same pass: the outgoing clip still holds weight
    // while the incoming name is already current (death->idle sweeps the
    // corpse pose under the feet for a few frames = phantom -1m sink).
    // |off| >= 50 isn't drift - it's the pre-bake/unit-scale artifact (raw
    // source-units clip before canonicalization lands). That class is the
    // hip-cap's job; the canary hunts the 0.6-3m "marker at his feet" drift.
    if (!this.anim.transitioning && !ONESHOT_CLIPS.has(this.anim.currentClipName ?? '') && Math.abs(off) > 0.6 && Math.abs(off) < 50) {
      glitch('model-offset', { variant: this.variant, clip: this.anim.currentClipName ?? '?',
        state: this.anim.currentState, rise: Math.round(off * 10) / 10,
        mesh: minMesh?.name || minMesh?.uuid.slice(0, 8) || '?' });
    }
  }

  private auditStretch(dt: number): void {
    this.stretchAt -= dt;
    if (this.stretchAt > 0) {return;}
    this.stretchAt = 2;
    if (!this.model || !this.model.visible || this.skinnedMeshes.length === 0) {return;}
    this.model.updateMatrixWorld(true);
    let maxSq = 0, bi = -1, bj = -1;
    let maxMesh: THREE.SkinnedMesh | undefined;
    let minBoneY = Infinity;
    let minMesh: THREE.SkinnedMesh | undefined;
    for (const sm of this.skinnedMeshes) {
      const floorY = this.scanMeshFloor(sm);
      if (floorY < minBoneY) {minBoneY = floorY; minMesh = sm;}
      const spread = PlayerModel.meshBoneSpread(sm);
      if (spread.max > maxSq) { maxSq = spread.max; bi = spread.i; bj = spread.j; maxMesh = sm; }
    }
    // Sink/rise canary - HUD markers aim at the logical capsule (feet +
    // head room), so a clip that drags the skeleton off the collider
    // reads as "marker at his feet" (mesh floated up) or "marker over
    // nothing" (mesh sank). Bones sit inside the mesh surface, so flag
    // only past a margin animation bob can't reach (~0.6m).
    if (this.model.parent) {this.sinkCanary(minBoneY, minMesh);}
    if (maxSq > 64) {
      const bn = maxMesh && bi >= 0 ? `${maxMesh.skeleton.bones[bi]?.name}↔${maxMesh.skeleton.bones[bj]?.name}` : '?';
      glitch('model-stretch', {
        variant: this.variant,
        clip: this.anim.currentClipName ?? '?',
        state: this.anim.currentState,
        spread: Math.round(Math.sqrt(maxSq)),
        bones: bn,
      });
    }
  }

  /** Barrel-tip world point - third-person beam/tracer anchor. */
  muzzleWorld(out: THREE.Vector3): boolean {
    return this.gunCtl.muzzleWorld(out);
  }

  // Recoil: exponential decay kick on the gun (position + muzzle flip);
  // muzzle flash is a ~90ms pop decaying on the same curve.
  /** Third-person weapon swap - the same lower→switch→raise the
   *  viewmodel plays (its timings: 0.12s down, 0.16s up). */
  weaponSwap(): void { this.fx.weaponSwap(); }
  weaponThrow(): void { this.fx.weaponThrow(); }
  weaponPunch(): void { this.fx.weaponPunch(); }
  landPulse(impactSpeed: number): void { this.fx.landPulse(impactSpeed); }

  /** Swap the hand prop to the real weapon's silhouette. The wire only
   *  reveals a remote's weapon when they use it (playerShot/kill feed),
   *  so types without a baked model - or not yet seen firing - keep the
   *  generic prop rather than guess wrong. */
  setWeapon(wt: number | undefined): void {
    if (wt === undefined) {return;}
    this.gunCtl.setWeapon(wt);
  }

  /** Damage white-pop - creature-style hit readability on the robot body. */
  damageFlash(): void { this.fx.damageFlash(); }

  // Procedural fire kick + muzzle flash - call when the remote player shoots.
  fire(weaponType?: number): void {
    this.pose.fire();
    // A shot reveals the held weapon - swapping the prop first means the
    // muzzle flash frames the right barrel.
    if (weaponType !== undefined && weaponType !== WeaponType.Melee) {this.setWeapon(weaponType);}
    this.fx.fire(weaponType);
  }

  setPosition(x: number, y: number, z: number): void {
    if (this.model) {
      // Position represents feet; feetOffsetY lifts rigs whose authored
      // origin isn't at their feet so capsule bottom == mesh bottom.
      this.model.position.set(x, y + this.feetOffsetY, z);
    }
    // Collider gizmo is a child of the model, so it moves with it automatically
  }

  /** Where the rendered body actually is (feet) - null before the GLB
   *  loads. The bot watchdog diffs this against the logical position to
   *  catch a stalled tick/interpolation path. */
  getModelPosition(out: THREE.Vector3): boolean {
    if (!this.model) {return false;}
    out.copy(this.model.position);
    out.y -= this.feetOffsetY;
    return true;
  }

  /** Directional body lean (jet thrust tilt): pitch = forward/back,
   *  roll = sideways. Set every frame a jet is active; pass 0,0 to ease
   *  back to level. Applied to the whole model so it composes with
   *  whatever clip is playing - TA-style directional jetting reads from
   *  body tilt, not a per-direction clip set (UAL has none). */
  setBodyLean(pitch: number, roll: number): void { this.fx.setBodyLean(pitch, roll); }

  setRotation(yaw: number, pitch: number, roll = 0): void {
    if (this.model) {
      // YXZ so lean pitch/roll resolve in the yawed (facing) frame.
      if (this.model.rotation.order !== 'YXZ') {this.model.rotation.order = 'YXZ';}
      this.model.rotation.y = yaw + (RIG_MANIFEST[this.variant]?.yaw ?? 0);
      this.lastRoll = roll;
      this.model.rotation.z = roll;
      this.pose.aimPitch = pitch;
      // Don't apply pitch to body - it's an aiming angle, not body orientation.
      // It goes to the head bone in update(), after the mixer writes the pose.
    }
  }

  setVisible(visible: boolean): void {
    if (this.model) {
      this.model.visible = visible;
    }
  }

  /** The ~300-node rig (mostly bones) costs traversal in updateMatrixWorld
   *  and projectObject even while invisible - detaching is the only prune,
   *  since matrixAutoUpdate flags don't stop the walk. Offscreen remotes
   *  detach; stale matrixWorlds correct themselves on re-add. */
  setSceneDetached(detached: boolean): void {
    this._detached = detached;
    if (!this.model) {return;}
    if (detached) {this.scene.remove(this.model);}
    else {this.scene.add(this.model);}
  }
  private _detached = false;

  // Ghost shimmer - translucent material SWAP for the decloak-reveal.
  // The meshes' real materials ride in ghostBaseline while each source
  // mat resolves to one shared translucent variant, so nothing ever gets
  // mutated - baked/GLB mats serve every model and the viewmodel palette
  // alike, and mutating them would shimmer every gun in the client. This
  // is also why hand-prop mats never need per-model clones.
  private ghostBaseline: Map<THREE.Mesh, THREE.Material | THREE.Material[]> | null = null;
  private static ghostVariants = new Map<string, THREE.Material>();
  private static ghostOf(m: THREE.Material, rim: number): THREE.Material {
    // Keyed by source+rim: shared source mats (prop recipes) can ghost
    // under a red enemy rim and a green friendly one at once, and clone()
    // drops onBeforeCompile - the fresnel rim is re-injected per variant.
    const key = `${m.uuid}:${rim}`;
    let g = this.ghostVariants.get(key);
    if (!g) {
      g = m.clone();
      g.transparent = true;
      g.opacity = 0.28;
      g.depthWrite = false;
      this.ghostVariants.set(key, g);
    }
    patchRimMat(g, rim);
    return g;
  }
  setGhost(on: boolean): void {
    if (!this.model) {return;}
    if (on) {
      if (this.ghostBaseline) {return;}
      this.ghostBaseline = new Map();
      this.model.traverse((child): void => {
        const mesh = child as THREE.Mesh;
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (!mat) {return;}
        // The IFF hull rides this.hullMat - ghosting it fades the enemy
        // outline to 28% exactly when he's stale/half-cloaked (still a
        // live target). Body shimmers, the silhouette stays hostile-red.
        if (mat === this.hullMat) {return;}
        this.ghostBaseline!.set(mesh, mat);
        const rim = this.mats.rimColor;
        mesh.material = Array.isArray(mat) ? mat.map((m): THREE.Material<THREE.MaterialEventMap> => PlayerModel.ghostOf(m, rim)) : PlayerModel.ghostOf(mat, rim);
      });
      return;
    }
    if (!this.ghostBaseline) {return;}
    for (const [mesh, mat] of this.ghostBaseline) {mesh.material = mat;}
    this.ghostBaseline = null;
  }

  /** Friend-or-foe tint on the debug hitbox - remotes recolor on team
   *  assign; untouched models stay the default friendly green. The hex is
   *  cached so a call landing before the GLB load still tints the capsule
   *  when it's built. */
  setColliderColor(hex: number): void { this.collider.setColor(hex); }

  /** Debug (?debug / menu DEBUG): render the body as wireframe so it can
   *  be eyeballed against the collider capsule. */
  setWireframe(on: boolean): void { this.mats.setWireframe(on, this.model); }
  /** Team tint - hex lerps every body material toward the hue, null
   *  restores the authored palette. Vertexized parts take the same
   *  lerp through their color attribute (armor verts only). */
  setTeamTint(hex: number | null): void {
    this.mats.setTint(hex);
    if (this.atlasParts.length === 0) {return;}
    const tint = hex === null ? null : new THREE.Color(hex).lerp(new THREE.Color(0x20_20_24), 0.2);
    for (const sm of this.atlasParts) {
      for (const g of [sm.geometry, sm.userData.baseGeo as THREE.BufferGeometry | undefined]) {
        if (g) {tintGeo(g, tint);}
      }
    }
  }
  /** Fresnel rim experiment - emissive edge glow on the body mats; the
   *  hand prop's shared material is cloned per model so it rims too
   *  without leaking onto every other model's gun. */
  setRim(hex: number | null): void {
    // Pre-load callers (offline bots get team marks at roster add, before
    // the GLB lands) drop onto pending - the post-load block replays them.
    if (!this.model) {this.pendingRim = hex; return;}
    const gm = this.gunCtl.mesh;
    if (gm && (gm.material as THREE.MeshStandardMaterial).isMeshStandardMaterial && !gm.userData.rimCloned) {
      gm.material = (gm.material as THREE.Material).clone();
      gm.userData.rimCloned = true;
      this.mats.extraRim.push(gm.material);
    }
    this.mats.setRim(hex);
    // Ghost variants are keyed by the rim live at ghost-on - a remote
    // ghosted before his first team mark wears a rim=0 clone that this
    // setRim never reaches (variants aren't in the clone registry).
    // Re-swap the worn clones onto the new rim key.
    if (this.ghostBaseline) {
      const rim = this.mats.rimColor;
      for (const [mesh, mat] of this.ghostBaseline) {
        mesh.material = Array.isArray(mat) ? mat.map((m): THREE.Material<THREE.MaterialEventMap> => PlayerModel.ghostOf(m, rim)) : PlayerModel.ghostOf(mat, rim);
      }
    }
  }

  // Inverted-hull outline: per SkinnedMesh a clone sharing the SAME
  // skeleton (animates for free, no geometry copy) with a flat BackSide
  // material whose vertex shader puffs verts along normals - every
  // plate expands on its own axes, which is the hull a hard-surface
  // model needs (uniform scale would drift the parts apart).
  private hullMat: THREE.MeshBasicMaterial | null = null;
  private pendingOutline: number | null | undefined;
  private pendingRim: number | null | undefined;
  private readonly hulls: THREE.SkinnedMesh[] = [];
  private readonly gunHulls: THREE.Mesh[] = [];

  // Hull-only welded copies - owned by the rebuild, disposed on the next
  // one. Everything else riding gunHulls is shared prop geometry.
  private gunHullGeos: THREE.BufferGeometry[] = [];
  // Same ownership for BODY hull welds (buildHulls) - invalidateHulls and
  // dispose both drop them, or every outline rebuild leaked one per part.
  private ownedHullGeos: THREE.BufferGeometry[] = [];

  // Instance-owned merged body geos (atlas clone, rigid-fold outputs) -
  // the GLB parts themselves are SkeletonUtils-shared across instances and
  // must never be disposed here; only what THIS instance baked/cloned.
  private ownedBodyGeos: THREE.BufferGeometry[] = [];
  private disposeGunHullGeos(): void {
    for (const g of this.gunHullGeos) {g.dispose();}
    this.gunHullGeos.length = 0;
    for (const g of this.ownedHullGeos) {g.dispose();}
    this.ownedHullGeos.length = 0;
  }

  private rebuildGunHulls(): void {
    for (const h of this.gunHulls) {h.parent?.remove(h);}
    this.gunHulls.length = 0;
    this.disposeGunHullGeos();
    if (!this.hullMat || this.hulls.length === 0) {return;}
    const g = this.gunCtl.group;
    if (!g) {return;}
    const src: THREE.Mesh[] = [];
    g.traverse((o): void => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !(m as THREE.SkinnedMesh).isSkinnedMesh) {src.push(m);}
    });
    for (const m of src) {
      // Prop geos can ship without normals - that renders them flat black
      // AND NaNs the hull's normal-extrude (invisible). computeVertexNormals
      // fixes both; safe on the shared geo.
      if (!m.geometry.attributes.normal) {m.geometry.computeVertexNormals();}
      // Inverted hull cracks at hard edges when coincident verts carry
      // SPLIT normals (each face copy extrudes its own way). Weld a
      // hull-only copy BY POSITION ONLY (uv/face-normal splits would
      // veto the merge) so the extrude directions are smooth.
      // Body meshes skip this - they're already smooth-shaded and their
      // normals get skinned (a welded clone wouldn't animate).
      let hgeo = m.geometry;
      if (!m.geometry.index) {
        const posOnly = new THREE.BufferGeometry();
        posOnly.setAttribute('position', m.geometry.attributes.position);
        const welded = mergeVertices(posOnly);
        posOnly.dispose(); // mergeVertices clones - the soup input is dead weight
        hgeo = welded;
        this.gunHullGeos.push(hgeo);
      }
      const h = new THREE.Mesh(hgeo, this.hullMat);
      h.position.copy(m.position); h.quaternion.copy(m.quaternion); h.scale.copy(m.scale);
      h.renderOrder = 2; h.frustumCulled = false;
      (m.parent ?? g).add(h);
      this.gunHulls.push(h);
    }
    for (const h of this.gunHulls) {h.visible = this.hulls[0]?.visible ?? false;}
  }

  /** The atlas/LOD mesh swaps above consume the meshes hull clones were
   *  parented to - leave them and `hulls.length > 0` suppresses every
   *  future rebuild (the "enemy with no outline" bug). Drop the orphans;
   *  the next setOutline tick rebuilds on the live meshes. */
  private invalidateHulls(): void {
    if (this.hulls.length === 0 && this.gunHulls.length === 0) {return;}
    for (const h of this.hulls) {h.removeFromParent();}
    for (const h of this.gunHulls) {h.removeFromParent();}
    this.hulls.length = 0;
    this.gunHulls.length = 0;
    this.disposeGunHullGeos();
  }

  /** Enemy outline - hex shows a normal-extruded silhouette drawn
   *  through occluders (depthTest off = wallhack read), null hides. */
  setOutline(hex: number | null): void {
    if (!this.model) {this.pendingOutline = hex; return;}
    if (hex !== null && this.hulls.length === 0) {this.buildHulls();}
    if (this.hullMat && hex !== null) {this.hullMat.color.setHex(hex);}
    for (const h of this.hulls) {h.visible = hex !== null;}
    for (const h of this.gunHulls) {h.visible = hex !== null;}
  }

  // First outline ask builds the whole rim set: shared hull material,
  // one cloned skinned mesh per body part, gun-prop hulls.
  private buildHulls(): void {
    this.ensureHullMat();
    // Clone nodes, not geometry: each hull shares the source's
    // geometry + skeleton, only the material differs.
    for (const sk of this.skinnedMeshes) {
      // Same split-normal crack as the gun: plate hard edges carry
      // divergent per-face normals, so the clip push shreds the ring.
      // Weld a hull-only copy carrying the SKIN attributes (position
      // alone won't merge uv/normal splits) - verts with different
      // bone weights stay split, which is correct for animation.
      let hgeo: THREE.BufferGeometry = sk.geometry;
      const pos = sk.geometry.attributes.position;
      if (pos && sk.geometry.attributes.skinIndex && !(pos as THREE.BufferAttribute & { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute) {
        // Quantized bakes ship normalized u16 positions - weld reads
        // them fine but computeVertexNormals can't setX floats into a
        // normalized int array. Dequantize the positions copy first;
        // missing/odd attr types leave hgeo on the source geometry.
        try {
          const skin = new THREE.BufferGeometry();
          const p = pos as THREE.BufferAttribute;
          const parr = new Float32Array(p.count * 3);
          for (let i = 0; i < p.count; i += 1) {parr[i * 3] = p.getX(i); parr[i * 3 + 1] = p.getY(i); parr[i * 3 + 2] = p.getZ(i);}
          skin.setAttribute('position', new THREE.BufferAttribute(parr, 3));
          skin.setAttribute('skinIndex', sk.geometry.attributes.skinIndex);
          skin.setAttribute('skinWeight', sk.geometry.attributes.skinWeight);
          const w = mergeVertices(skin);
          skin.dispose(); // mergeVertices clones - the un-welded input is dead weight
          if (w.index) {w.computeVertexNormals(); hgeo = w; this.ownedHullGeos.push(w);}
        } catch { /* hull is cosmetic - a failed weld drops the rim, not the game */ }
      }
      const h = new THREE.SkinnedMesh(hgeo, this.hullMat!);
      h.bind(sk.skeleton, sk.bindMatrix);
      // Non-identity source node transforms would offset the hull.
      h.position.copy(sk.position); h.quaternion.copy(sk.quaternion); h.scale.copy(sk.scale);
      h.renderOrder = 2;
      h.frustumCulled = false;
      (sk.parent ?? this.model!).add(h);
      this.hulls.push(h);
    }
    this.rebuildGunHulls(); // the held prop is part of the silhouette
  }

  private ensureHullMat(): void {
    if (this.hullMat) {return;}
    // Normal depth test: the inflated shell occludes behind the body
    // so only the silhouette rim survives - and the rim hides behind
    // walls with the body, matching the OW enemy rule (through-wall
    // is an ally privilege; wallhack-red enemies would be broken).
    this.hullMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide, depthWrite: false, toneMapped: false });
    this.hullMat.onBeforeCompile = (sh): void => {
      // uHull stays tiny - only enough to un-z-fight the backfaces;
      // it rides model scale so a small rig's ring vanishes if it
      // does the visible work. uHullPx is NDC - same pixel rim on
      // every body at every distance.
      sh.uniforms.uHull = { value: 0.006 };
      // Rim width ∝ √distance - constant-px reads fat when bodies
      // shrink at range, world-constant vanishes; sqrt splits it.
      // 0.019 → ~2.5px at 10m, ~1px at 60m, ~0.5px past 120m.
      sh.uniforms.uHullPx = { value: 0.019 };
      sh.vertexShader = `uniform float uHull;\nuniform float uHullPx;\n${sh.vertexShader}`.replace(
        '#include <project_vertex>',
        `// FLIP_SIDED is defined for BackSide materials and negates
// transformedNormal - un-negate or the clip push shrinks the shell
// INTO the body instead of ringing it.
#if defined(USE_SKINNING) || defined(USE_ENVMAP)
vec3 hullObjN = objectNormal; vec3 hullViewN = -transformedNormal;
#else
vec3 hullObjN = normal; vec3 hullViewN = normalize(normalMatrix * normal);
#endif
transformed += normalize(hullObjN) * uHull;
#include <project_vertex>
// World-space nudge alone is subpixel past ~20m - expand again in clip
// space along the VIEW-space normal for a constant ~2px rim at range.
vec4 hullN = projectionMatrix * vec4(hullViewN, 0.0);
gl_Position.xy += normalize(hullN.xy + vec2(1e-6)) * uHullPx * sqrt(max(gl_Position.w, 0.25));`);
    };
  }

  setColliderVisible(visible: boolean, force = false): void {
    this.collider.setVisible(visible, force);
  }

  removeColliderGizmo(): void {
    this.collider.remove(this.model);
  }

  addColliderGizmo(): void {
    if (this.model) {this.collider.reattach(this.model);}
  }

  setScale(scale: number): void {
    // Class bodies carry the class silhouette in the GLB itself - a
    // _classScale bump on top would double the tiering.
    if (CLASS_BODY_SPEC[this.variant]) {return;}
    this._visScale = scale;
    if (this.model) {
      // Multiply the model's own fit scale (0.5 robot, 2.0/size.y mannequin)
      // so the armor-class bump composes with whichever GLB loaded.
      this.model.scale.setScalar((this.modelScale || 0.5) * scale);
      // The gizmo is a child of the scaled root - rebuild it so the wire
      // still traces the sim capsule, not the bumped silhouette.
      if (this.collider.attached) {
        this.setColliderCapsule(this.collider.cap ?? {
          height: CAPSULE_CENTER_Y * 2, half: CAPSULE_CYLINDER_HEIGHT / 2, radius: PLAYER_RADIUS,
        });
      }
    }
  }

  dispose(): void {
    logger.debug('DISPOSE called');
    this._disposed = true;
    this.releaseVeil();
    if (this.model) {
      this.scene.remove(this.model);
      logger.debug('MODEL REMOVED from scene');
      this.anim.dispose();
      this.model = null;
      this.gibParts = null; // just (mesh, indices) - nothing GPU-owned here
      this.mats.dispose();
    }
    this.disposeGunHullGeos();
    for (const g of this.ownedBodyGeos) {g.dispose();}
    this.ownedBodyGeos = [];
    this.collider.dispose();
  }
}
