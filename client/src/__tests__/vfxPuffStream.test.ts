import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { ConstantValue, IntervalValue, type ParticleSystem } from 'three.quarks';

import { fxPuffStream, updateVfx, type PuffSpec } from '../effects/vfx.js';
import { initVfx, pools, vfxBatcher } from '../effects/vfxRuntime.js';

const spec = (over: Partial<PuffSpec> = {}): PuffSpec => ({
  count: 2,
  velMin: [-1, -1, -1], velMax: [1, 1, 1],
  lifeMin: 0.2, lifeMax: 0.4,
  colA: [1, 0, 0], colB: [0, 1, 0],
  gravity: true,
  ...over,
});

describe('fxPuffStream', (): void => {
  it('reuses one reseeded looping system per owner, then pools it once idle and empty', (): void => {
    vi.useFakeTimers();
    try {
      initVfx(new THREE.Scene());
      const owner = {};
      const pos = new THREE.Vector3(1, 2, 3);
      fxPuffStream(owner, pos, spec());
      fxPuffStream(owner, pos, spec({ lifeMin: 0.5, lifeMax: 0.8, sizeScale: 2, count: 3 }));

      const systems = [...(vfxBatcher()?.systemToBatchIndex.keys() ?? [])] as ParticleSystem[];
      expect(systems).toHaveLength(1);
      const ps = systems[0]!;
      expect(ps.looping).toBe(true);
      expect(ps.startLife).toBeInstanceOf(IntervalValue);
      expect((ps.startLife as IntervalValue).a).toBeCloseTo(0.5);
      expect((ps.startLife as IntervalValue).b).toBeCloseTo(0.8);
      expect(ps.startSize).toBeInstanceOf(ConstantValue);
      expect((ps.startSize as ConstantValue).value).toBeCloseTo(0.6);
      expect((ps.emissionOverTime as ConstantValue).value).toBeGreaterThan(0);
      expect(ps.emitter.position.x).toBeCloseTo(1);

      for (let i = 0; i < 10; i += 1) {updateVfx(1 / 60, new THREE.Vector3());}
      expect(ps.particleNum).toBeGreaterThan(0);

      vi.advanceTimersByTime(181);
      for (let i = 0; i < 80; i += 1) {updateVfx(1 / 60, new THREE.Vector3());}
      expect(pools.get('puffstream:0:1')?.length ?? 0).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
