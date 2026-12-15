import * as THREE from 'three';
import { mkGltfLoader, loadGlbOrMain, type loadGltfCached } from '../gltfLoad';
import { pendingHeavy } from '../game/bootWarmup.js';
import { bakeVertexAO } from '../effects/vertexAO.js';
import { assetUrl } from '../core/assetUrl.js';
import { Logger } from '../core/Logger.js';
import { markLeakTemplateResources } from '../core/leakWatch.js';

// Rig URLs whose cached template already carries the gunmetal bake -
// the bake mutates shared geometry, so it must run exactly once per URL.
export const gunmetalBaked = new Set<string>();
export const gunmetalBake = new Map<string, Promise<void>>();

// deterministic, so the first instance of a variant stashes a pristine
// clone of its finished model and every later instance clones THAT -
// skipping consolidate/vertexize/merge/atlas entirely (~580ms CPU per
// spawn measured). Materials in the stash are deep-copied once so the
// live instance's flash/tint mutations can never leak into later clones;
// each adopt re-clones them per instance through mats.prep as usual.
// Geometry stays shared across clones (SkeletonUtils.clone semantics) -
// the merge output buffers exist once per variant per session.
export interface ProcessedTemplate { scene: THREE.Group; modelScale: number; feetOffsetY: number; lodGeoBuckets: number[][] | null; animations?: THREE.AnimationClip[] }
export const processedTemplates = new Map<string, ProcessedTemplate>();

/** templatedump harness access - the finished body pre-export. */
export function getProcessedTemplate(variant: string): ProcessedTemplate | undefined {
  return processedTemplates.get(variant);
}

/** Bake-time seeding: a shipped templates/<variant>.glb fills the same
 *  cache the first live process would - the runtime never pays even the
 *  first-per-variant pipeline when the bake file exists. */
export function seedProcessedTemplate(variant: string, tmpl: ProcessedTemplate): void {
  if (processedTemplates.has(variant)) {return;}
  // Finished templates are permanent variant keyed clone sources. Mark
  // their exact resources as cache-owned; instance clones stay visible
  // because retention is identity-based rather than userData-copied.
  markLeakTemplateResources(tmpl.scene, true);
  processedTemplates.set(variant, tmpl);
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
export function ensureGunmetalBake(url: string, gltf: Awaited<ReturnType<typeof loadGltfCached>>): void {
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
        catch (error) { Logger.warn('gunmetal AO bake failed', error); }
        finally { pendingHeavy.n -= 1; res(); }
        performance.mark('load:aoBakeDone');
      })();
    }, 0);
  }));
}

export function prefetchTemplate(variant: string): Promise<boolean> {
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
