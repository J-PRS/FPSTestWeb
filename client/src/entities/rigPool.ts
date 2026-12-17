import type * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { mkGltfLoader, loadGltfCached } from '../gltfLoad.js';
import { Logger } from '../core/Logger.js';
import { markLeakPooled } from '../core/leakWatch.js';
import { RIG_MANIFEST } from './playerClips.js';
import { processedTemplates, prefetchTemplate } from './playerTemplates.js';
import type { PlayerModelVariant } from './PlayerModel.js';

// SkeletonUtils.clone runs ~10-30ms synchronously the first time a rig
// variant is copied - a remote joining mid-match pays it on that frame
// (the w:player worst-spike in the perf flame). The pool pre-clones each
// armor-class rig during boot warmup; joins grab a clone off the shelf,
// and the shelf refills on a macrotask.
const _pool = new Map<PlayerModelVariant, THREE.Group[]>();
const _warmed = new Set<PlayerModelVariant>();
const loader = mkGltfLoader();

export function warmRig(variant: PlayerModelVariant, n = 1): void {
  const url = RIG_MANIFEST[variant]?.url;
  if (!url || _warmed.has(variant)) {return;}
  _warmed.add(variant);
  void (async (): Promise<void> => {
    // Prefer the processed template. Raw rig clones cannot adopt the
    // template fast path (they lack its merged geometry/materials), so a
    // raw pool was decorative exactly where joins needed it.
    await prefetchTemplate(variant).catch((): boolean => false);
    const source = processedTemplates.get(variant)?.scene ?? (await loadGltfCached(loader, url)).scene;
    let clones = _pool.get(variant);
    if (!clones) {clones = []; _pool.set(variant, clones);}
    // Trickle one clone per macrotask: the synchronous depth-4 burst sat
    // inside the veil window stealing 40-120ms of main-thread per variant
    // from the compile/validation critical path. Spread out, a mid-join in
    // the first second can still catch shallow depth - same as the refill
    // path already tolerates.
    const trickle = (): void => {
      if (clones!.length >= n) {return;}
      const clone = SkeletonUtils.clone(source) as THREE.Group;
      markLeakPooled(clone, true);
      clones!.push(clone);
      if (clones!.length < n) {setTimeout(trickle, 0);}
    };
    trickle();
  })().catch((error): void => {
    _warmed.delete(variant);
    Logger.warn('rig pool warm failed', { variant, error });
  });
}

/** Grab a pre-cloned rig scene if the pool has one, else null (caller
 *  falls back to a live clone). Always refills in the background. */
export function takeRig(variant: PlayerModelVariant, source: THREE.Group): THREE.Group | null {
  const clones = _pool.get(variant);
  const out = clones && clones.length > 0 ? clones.pop()! : null;
  // Refill on a macrotask so a burst of joins doesn't stall the frame.
  if (out) {
    markLeakPooled(out, false);
    setTimeout((): void => {
      const clone = SkeletonUtils.clone(source) as THREE.Group;
      markLeakPooled(clone, true);
      clones!.push(clone);
    }, 0);
  }
  return out;
}
