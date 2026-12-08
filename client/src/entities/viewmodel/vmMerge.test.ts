import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { mergeWeaponStatics } from './vmMerge.js';
import { mkBolt } from './weaponsGeoBallistic.js';

describe('mergeWeaponStatics', () => {
  it('collapses static decoration, keeps animated parts, saves meshes', () => {
    const g = mkBolt();
    const countMeshes = (): { total: number; visible: number } => {
      let total = 0, visible = 0;
      g.traverse((o): void => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {total += 1; if (m.visible) {visible += 1;}}
      });
      return { total, visible };
    };
    const before = countMeshes();
    const namedBefore = ['bowBolt', 'bowDrum', 'bowString', 'armL', 'armR', 'strLegL', 'strLegR']
      .map((n): boolean => !!g.getObjectByName(n));
    const saved = mergeWeaponStatics(g);
    const after = countMeshes();
    const namedAfter = ['bowBolt', 'bowDrum', 'bowString', 'armL', 'armR', 'strLegL', 'strLegR']
      .map((n): boolean => !!g.getObjectByName(n));
    console.log(`bolt meshes ${before.total}->${after.total} (visible ${before.visible}->${after.visible}) saved=${saved}`);
    expect(saved).toBeGreaterThan(0);
    expect(after.total).toBeLessThan(before.total);
    // animated parts survive exactly
    expect(namedAfter).toEqual(namedBefore);
    // merged meshes are per-material: visible mesh count small now
    expect(before.total - after.total).toBeGreaterThanOrEqual(10);
  });
});
