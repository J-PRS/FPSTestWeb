import type * as THREE from 'three';
import { patchRimMat } from './playerMats.js';

type MaterialSlot = THREE.Material | THREE.Material[];

// Ghost shimmer is a material SWAP, never a mutation: shared baked/GLB
// materials serve every model, so mutating them would shimmer every gun
// in the client. Each source+rim resolves to one shared translucent
// variant while the mesh's original material rides the baseline map.
export class PlayerGhost {
  private baseline: Map<THREE.Mesh, MaterialSlot> | null = null;
  private static variants = new Map<string, THREE.Material>();

  private static ghostOf(m: THREE.Material, rim: number): THREE.Material {
    // Keyed by source+rim: shared source mats can ghost under a red enemy
    // rim and a green friendly one at once, and clone() drops
    // onBeforeCompile - the fresnel rim is re-injected per variant.
    const key = `${m.uuid}:${rim}`;
    let g = PlayerGhost.variants.get(key);
    if (!g) {
      g = m.clone();
      g.transparent = true;
      g.opacity = 0.28;
      g.depthWrite = false;
      PlayerGhost.variants.set(key, g);
    }
    patchRimMat(g, rim);
    return g;
  }

  private static swap(slot: MaterialSlot, rim: number): MaterialSlot {
    return Array.isArray(slot) ? slot.map((m): THREE.Material => PlayerGhost.ghostOf(m, rim)) : PlayerGhost.ghostOf(slot, rim);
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
        mesh.material = PlayerGhost.swap(mat, rim);
      });
      return;
    }
    this.restore();
  }

  /** Ghost variants are keyed by the rim live at ghost-on. Re-swap worn
   *  clones when a late team mark changes that rim. */
  refreshRim(rim: number): void {
    if (!this.baseline) {return;}
    for (const [mesh, mat] of this.baseline) {mesh.material = PlayerGhost.swap(mat, rim);}
  }

  restore(): void {
    if (!this.baseline) {return;}
    for (const [mesh, mat] of this.baseline) {mesh.material = mat;}
    this.baseline = null;
  }
}
