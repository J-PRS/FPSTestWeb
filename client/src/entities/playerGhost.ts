import type * as THREE from 'three';
import { patchRimMat } from './playerMats.js';

type MaterialSlot = THREE.Material | THREE.Material[];

// Ghost shimmer is a material SWAP, never a mutation: shared baked/GLB
// materials serve every model, so mutating them would shimmer every gun
// in the client. Variants are owned per ghost activation, not globally:
// body materials are per-model clones, so a static source-uuid cache
// ratcheted one immortal ghost material per ghosted corpse.
export class PlayerGhost {
  private baseline: Map<THREE.Mesh, MaterialSlot> | null = null;
  private variants = new Map<string, THREE.Material>();

  private ghostOf(m: THREE.Material, rim: number): THREE.Material {
    // Keyed by source+rim inside this activation: one source shared by
    // many meshes still resolves to one translucent variant, while enemy
    // and friendly rims never share a fresnel patch.
    const key = `${m.uuid}:${rim}`;
    let g = this.variants.get(key);
    if (!g) {
      g = m.clone();
      g.transparent = true;
      g.opacity = 0.28;
      g.depthWrite = false;
      this.variants.set(key, g);
    }
    patchRimMat(g, rim);
    return g;
  }

  private swap(slot: MaterialSlot, rim: number): MaterialSlot {
    return Array.isArray(slot) ? slot.map((m): THREE.Material => this.ghostOf(m, rim)) : this.ghostOf(slot, rim);
  }

  private disposeVariants(): void {
    for (const g of this.variants.values()) {g.dispose();}
    this.variants.clear();
  }

  set(on: boolean, model: THREE.Group | null, outlineMaterial: THREE.Material | null, rim: number): void {
    if (!model) {return;}
    if (on) {
      if (this.baseline) {return;}
      this.baseline = new Map();
      model.traverse((child): void => {
        const mesh = child as THREE.Mesh;
        const mat = mesh.material as MaterialSlot | undefined;
        if (!mat) {return;}
        // The IFF hull must not shimmer with the body: enemy silhouettes
        // stay hostile-red exactly while their owner is stale/decloaking.
        if (mat === outlineMaterial) {return;}
        this.baseline!.set(mesh, mat);
        mesh.material = this.swap(mat, rim);
      });
      return;
    }
    this.restore();
  }

  /** Ghost variants are keyed by the rim live at ghost-on. Re-swap worn
   *  clones when a late team mark changes that rim. */
  refreshRim(rim: number): void {
    if (!this.baseline) {return;}
    const old = this.variants;
    this.variants = new Map();
    for (const [mesh, mat] of this.baseline) {mesh.material = this.swap(mat, rim);}
    for (const g of old.values()) {g.dispose();}
  }

  restore(): void {
    if (this.baseline) {
      for (const [mesh, mat] of this.baseline) {mesh.material = mat;}
      this.baseline = null;
    }
    this.disposeVariants();
  }

  dispose(): void {
    this.restore();
  }
}
