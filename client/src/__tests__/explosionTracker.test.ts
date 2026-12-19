import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import { ExplosionTracker } from '../utils/ExplosionTracker.js';

describe('ExplosionTracker shove grace', (): void => {
  afterEach((): void => { vi.restoreAllMocks(); });

  it('covers the measured 3016ms echo ceiling', (): void => {
    expect(ExplosionTracker.SHOVE_GRACE_MS).toBeGreaterThan(3016);
  });

  it('redeems a shove when its blast lands late but inside the grace', (): void => {
    const tr = new ExplosionTracker();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    tr.shoveArrived(1, 2, 3, 10, false);
    spy.mockReturnValue(1_000_000 + 3000); // past the old 2s, inside 3.2s
    expect(tr.expiredShoves(1_003_000)).toHaveLength(0);
    tr.addExplosion(new THREE.Vector3(1, 2, 3), 10, 'shooter');
    expect(tr.expiredShoves(1_003_000)).toHaveLength(0);
  });

  it('expires a shove past the grace', (): void => {
    const tr = new ExplosionTracker();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(0);
    tr.shoveArrived(0, 0, 0, 5, false);
    spy.mockReturnValue(ExplosionTracker.SHOVE_GRACE_MS + 100);
    expect(tr.expiredShoves(ExplosionTracker.SHOVE_GRACE_MS + 100)).toHaveLength(1);
  });
});
