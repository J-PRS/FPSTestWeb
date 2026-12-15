import { describe, expect, it } from 'vitest';
import { handWeaponGeo } from '../entities/handWeapons.js';
import { isLeakRetained } from '../core/leakWatch.js';
import { WeaponType } from '../../../shared/weapons.js';

describe('hand weapon geometry cache', () => {
  it('marks exact cached resources without inheriting retention into clones', () => {
    const hit = handWeaponGeo(WeaponType.PlasmaCannon);
    expect(hit).toBeDefined();
    expect(isLeakRetained(hit!.geo)).toBe(true);
    expect(isLeakRetained(hit!.geo.clone())).toBe(false);
    expect(hit!.mats.every((m) => isLeakRetained(m))).toBe(true);
  });
});
