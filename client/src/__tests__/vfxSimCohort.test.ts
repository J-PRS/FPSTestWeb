import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { ParticleSystem, ConstantValue } from 'three.quarks';
import { attachSystem, initVfx, updateVfx } from '../effects/vfxRuntime.js';

function makeSystem(): ParticleSystem {
  return new ParticleSystem({
    duration: 1,
    looping: true,
    emissionOverTime: new ConstantValue(0),
    emissionOverDistance: new ConstantValue(0),
    material: new THREE.MeshBasicMaterial(),
    worldSpace: true,
  });
}

describe('vfx sim cohorts', (): void => {
  it('alternates systems across frames while preserving each system\'s 30Hz cadence', (): void => {
    initVfx(new THREE.Scene());
    const a = makeSystem();
    const b = makeSystem();
    const au = vi.spyOn(a as unknown as { update(d: number): void }, 'update');
    const bu = vi.spyOn(b as unknown as { update(d: number): void }, 'update');
    attachSystem(a);
    attachSystem(b);

    updateVfx(1 / 60, new THREE.Vector3());
    expect(au.mock.calls.length + bu.mock.calls.length).toBe(1);
    updateVfx(1 / 60, new THREE.Vector3());

    expect(au).toHaveBeenCalledTimes(1);
    expect(bu).toHaveBeenCalledTimes(1);
    expect((au.mock.calls[0]?.[0] ?? 0) + (bu.mock.calls[0]?.[0] ?? 0)).toBeCloseTo(4 / 60, 5);
  });
});
