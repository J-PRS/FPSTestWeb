import { describe, it, expect } from 'vitest';
import type * as THREE from 'three';
import { mergeWeaponStatics, setTreeFrozen } from './vmMerge.js';
import { mkBolt } from './weaponsGeoBallistic.js';

describe('mergeWeaponStatics', () => {
  it('collapses static decoration, keeps animated parts, saves meshes', () => {
    const g = mkBolt();
    const countMeshes = (): { total: number; visible: number } => {
      const meshes: THREE.Mesh[] = [];
      g.traverse((o): void => { meshes.push(o as THREE.Mesh); });
      const real = meshes.filter((m): boolean => Boolean(m.isMesh));
      return { total: real.length, visible: real.filter((m): boolean => m.visible).length };
    };
    const before = countMeshes();
    const namedBefore = ['bowBolt', 'bowDrum', 'bowString', 'armL', 'armR', 'strLegL', 'strLegR']
      .map((n): boolean => Boolean(g.getObjectByName(n)));
    const saved = mergeWeaponStatics(g);
    const after = countMeshes();
    const namedAfter = ['bowBolt', 'bowDrum', 'bowString', 'armL', 'armR', 'strLegL', 'strLegR']
      .map((n): boolean => Boolean(g.getObjectByName(n)));
    expect(saved).toBeGreaterThan(0);
    expect(after.total).toBeLessThan(before.total);
    // animated parts survive exactly
    expect(namedAfter).toEqual(namedBefore);
    // merged meshes are per-material: visible mesh count small now
    expect(before.total - after.total).toBeGreaterThanOrEqual(10);
  });
});

describe('setTreeFrozen', () => {
  it('freezes compose subtree-wide and unfreezes bit-identical', () => {
    const g = mkBolt();
    g.updateMatrixWorld(true);
    const snap = new Map<string, number[]>();
    g.traverse((o): void => { snap.set(o.uuid, [...o.matrixWorld.elements]); });
    setTreeFrozen(g, true);
    const autos: boolean[] = [];
    g.traverse((o): void => { autos.push(o.matrixAutoUpdate); });
    expect(autos.some(Boolean)).toBe(false);
    // A holstered weapon's transforms are never written - a frame of
    // matrix updates must leave every matrixWorld untouched.
    g.updateMatrixWorld(true);
    g.traverse((o): void => {
      expect(o.matrixWorld.elements).toEqual(snap.get(o.uuid));
    });
    setTreeFrozen(g, false);
    const autos2: boolean[] = [];
    g.traverse((o): void => { autos2.push(o.matrixAutoUpdate); });
    expect(autos2.every(Boolean)).toBe(true);
    g.updateMatrixWorld(true);
    g.traverse((o): void => {
      expect(o.matrixWorld.elements).toEqual(snap.get(o.uuid));
    });
  });
});
