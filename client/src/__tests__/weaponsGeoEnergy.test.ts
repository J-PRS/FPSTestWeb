import type * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { mkPlasmaCannon } from '../entities/viewmodel/weaponsGeoEnergy.js';

describe('energy weapon material ownership', () => {
  it('plasma cannon reuses same-color glow materials', () => {
    const gun = mkPlasmaCannon();
    const byColor = new Map<number, Set<THREE.Material>>();
    gun.traverse((o): void => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) {return;}
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        const basic = mat as THREE.MeshBasicMaterial;
        if (!basic.isMeshBasicMaterial) {continue;}
        let set = byColor.get(basic.color.getHex());
        if (!set) {byColor.set(basic.color.getHex(), set = new Set());}
        set.add(basic);
      }
    });
    expect(byColor.get(0x33_FF_AA)?.size).toBe(1);
    expect(byColor.get(0x22_CC_88)?.size).toBe(1);
  });
});
