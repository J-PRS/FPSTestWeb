import * as THREE from 'three';
import { mkGltfLoader, loadGltfCached, loadGlbOrMain } from '../gltfLoad.js';
import { assetUrl } from '../core/assetUrl.js';
import { markLeakRetained } from '../core/leakWatch.js';
import { ATLAS_BLACK } from './playerModelMerge.js';

/** Shared class clip set: _tools/strip_anims.ts deduped the byte-identical
 *  32-clip payload (~518KB x 20 files) into class_anims.glb; class rigs now
 *  carry zero embedded anims and every model clones these instead. Falls
 *  back to the file's own set when present (unstripped rigs, mannequin). */
let classAnimsP: Promise<THREE.AnimationClip[]> | null = null;
export function classAnims(loader: ReturnType<typeof mkGltfLoader>): Promise<THREE.AnimationClip[]> {
  // Scout IS the pack - it keeps the shared 32-clip set embedded, so
  // stripped variants reuse its rig fetch (loadGltfCached dedupes URLs).
  classAnimsP ??= loadGltfCached(loader, assetUrl('/assets/models/class_scout.glb')).then((g): THREE.AnimationClip[] => g.animations);
  return classAnimsP;
}

const atlasGeoCache = new Map<string, THREE.BufferGeometry>();
const atlasPrefetch = new Map<string, Promise<THREE.BufferGeometry | null>>();

export function getAtlasGeometry(variant: string): THREE.BufferGeometry | undefined {
  return atlasGeoCache.get(variant);
}

export function stashAtlasGeometry(variant: string, geo: THREE.BufferGeometry): void {
  // Cache ownership is identity-marked: instance clones of this geometry
  // stay visible to leakWatch, while the permanent cache original does not
  // read as an off-scene orphan.
  markLeakRetained(geo, true);
  for (const key of ['__aoTex', '__fxTex'] as const) {
    const tex = geo.userData[key] as object | undefined;
    if (tex) {markLeakRetained(tex, true);}
  }
  atlasGeoCache.set(variant, geo);
}

/** Build-time atlas bake (modeldump/bake_atlas): a shipped
 *  <variant>_atlas.glb carries the merged geometry WITH baked
 *  ao/wear/grime attrs - loading it fills the same cache the runtime
 *  merge would, so mergeAtlasParts skips the whole 4-5s raycast bake.
 *  Missing file = silent live-bake fallback. */
export function prefetchAtlas(variant: string): Promise<THREE.BufferGeometry | null> {
  if (ATLAS_BLACK) {return Promise.resolve(null);} // black bodies bake nothing - the atlas GLB is dead weight
  let p = atlasPrefetch.get(variant);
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
      stashAtlasGeometry(variant, bg);
      performance.mark(`load:atlasBaked:${variant}`);
      return bg;
    })().catch((): null => null);
    atlasPrefetch.set(variant, p);
  }
  return p;
}

/** One surgered clip set per variant for the whole session: clone+rename
 *  is variant-deterministic and registerClip's surgery mutates in place,
 *  so after the first instance registers them the clips carry the surgery
 *  flag and every later instance binds the same finished objects - the
 *  O(clips x tracks x frames) surgery stops scaling with spawns. Clips are
 *  immutable at runtime, so sharing across mixers is safe. */
const variantClipsCache = new Map<string, THREE.AnimationClip[]>();

/** templatedump harness access - the surgered per-variant clip set, so the
 *  bake can embed exactly what the runtime would have computed. */
export function getVariantClips(variant: string): THREE.AnimationClip[] | undefined {
  return variantClipsCache.get(variant);
}

export function variantClips(variant: string, raw: THREE.AnimationClip[], renameRoot: boolean): THREE.AnimationClip[] {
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
