import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { handWeaponGeo } from '../entities/handWeapons.js';
import { installLeakWatch, isLeakRetained, leakCensus, resetLeakWatch, scanLeakWatchNow } from '../core/leakWatch.js';
import { WeaponType } from '../../../shared/weapons.js';

describe('hand weapon geometry cache', () => {
  it('marks exact cached resources without inheriting retention into clones', () => {
    const hit = handWeaponGeo(WeaponType.PlasmaCannon);
    expect(hit).toBeDefined();
    expect(isLeakRetained(hit!.geo)).toBe(true);
    expect(isLeakRetained(hit!.geo.clone())).toBe(false);
    expect(hit!.mats.every((m) => isLeakRetained(m))).toBe(true);
  });

  it('keeps the longbow hidden nocked-arrow decor out of the baked remote silhouette', () => {
    resetLeakWatch();
    try {
      installLeakWatch(new THREE.Scene());
      const hit = handWeaponGeo(WeaponType.Longbow);
      expect(hit).toBeDefined();
      const blackAdditive = hit!.mats.some((m): boolean => m.transparent
        && m.blending === THREE.AdditiveBlending
        && (m as THREE.MeshBasicMaterial).color?.getHex() === 0);
      expect(blackAdditive).toBe(false);
      scanLeakWatchNow();
      const arrowOrphans = (leakCensus().orphanExamples ?? [])
        .filter((e): boolean => e.carrier.includes('bowArrow') || e.birthCarrier.includes('bowArrow'));
      expect(arrowOrphans).toEqual([]);
    } finally {
      resetLeakWatch();
    }
  });
});
