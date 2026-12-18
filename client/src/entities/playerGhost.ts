import type * as THREE from 'three';
import { releaseLeakResource, retainLeakResource } from '../core/leakWatch.js';
import { patchRimMat } from './playerMats.js';

type MaterialSlot = THREE.Material | THREE.Material[];
type VariantEntry = { material: THREE.Material; refs: number };

// Ghost shimmer is a material SWAP, never a mutation: shared baked/GLB
// materials serve every model, so mutating them would shimmer every gun
// in the client. Variants are globally shared while referenced (warm rigs
// keep the program family alive), but refcounted per mesh use: body
// materials are per-model clones, so the old immortal uuid cache ratcheted
// one ghost material per ghosted corpse.
const variantCache = new Map<string, VariantEntry>();

function acquireVariant(source: THREE.Material, rim: number): THREE.Material {
  // Keyed by source+rim: shared source mats can ghost under a red enemy
  // rim and a green friendly one at once, and clone() drops
  // onBeforeCompile - the fresnel rim is re-injected per variant.
  const key = `${source.uuid}:${rim}`;
  let entry = variantCache.get(key);
  if (!entry) {
    const material = source.clone();
    material.transparent = true;
    material.opacity = 0.28;
    // depthWrite inherited from the source on purpose: a depth-writing
    // ghost self-occludes, so bodies read as fading shells instead of
    // x-ray soup. The old explicit false was cargo-culted ghost habit.
    entry = { material, refs: 0 };
    variantCache.set(key, entry);
  }
  patchRimMat(entry.material, rim);
  entry.refs += 1;
  return entry.material;
}

function releaseVariant(source: THREE.Material, rim: number): void {
  const key = `${source.uuid}:${rim}`;
  const entry = variantCache.get(key);
  if (!entry) {return;}
  entry.refs -= 1;
  if (entry.refs > 0) {return;}
  entry.material.dispose();
  variantCache.delete(key);
}

function eachMaterial(slot: MaterialSlot, fn: (m: THREE.Material) => void): void {
  if (Array.isArray(slot)) {for (const m of slot) {fn(m);}}
  else {fn(slot);}
}

/** Owns one model's ghost baseline; the variant cache owns shared clones. */
export class PlayerGhost {
  private baseline: Map<THREE.Mesh, MaterialSlot> | null = null;
  private activeRim = 0;

  private acquireSlot(slot: MaterialSlot, rim: number): MaterialSlot {
    return Array.isArray(slot) ? slot.map((m): THREE.Material => acquireVariant(m, rim)) : acquireVariant(slot, rim);
  }

  private releaseSlot(slot: MaterialSlot, rim: number): void {
    eachMaterial(slot, (m): void => { releaseVariant(m, rim); });
  }

  set(on: boolean, model: THREE.Group | null, outlineMaterial: THREE.Material | null, rim: number): void {
    if (!model) {return;}
    if (on) {
      if (this.baseline) {return;}
      this.baseline = new Map();
      this.activeRim = rim;
      model.traverse((child): void => {
        const mesh = child as THREE.Mesh;
        const mat = mesh.material as MaterialSlot | undefined;
        if (!mat) {return;}
        // The IFF hull must not shimmer with the body: enemy silhouettes
        // stay hostile-red exactly while their owner is stale/decloaking.
        if (mat === outlineMaterial) {return;}
        this.baseline!.set(mesh, mat);
        eachMaterial(mat, (m): void => { retainLeakResource(m); });
        mesh.material = this.acquireSlot(mat, rim);
      });
      return;
    }
    this.restore();
  }

  /** Ghost variants are keyed by the rim live at ghost-on. Re-swap worn
   *  clones when a late team mark changes that rim. */
  refreshRim(rim: number): void {
    if (!this.baseline || rim === this.activeRim) {return;}
    const oldRim = this.activeRim;
    for (const [mesh, mat] of this.baseline) {mesh.material = this.acquireSlot(mat, rim);}
    for (const mat of this.baseline.values()) {this.releaseSlot(mat, oldRim);}
    this.activeRim = rim;
  }

  restore(): void {
    if (!this.baseline) {return;}
    for (const [mesh, mat] of this.baseline) {
      mesh.material = mat;
      this.releaseSlot(mat, this.activeRim);
      eachMaterial(mat, (m): void => { releaseLeakResource(m); });
    }
    this.baseline = null;
  }

  dispose(): void {
    this.restore();
  }
}
