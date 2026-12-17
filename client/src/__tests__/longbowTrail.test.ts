import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { initVfx, updateVfx, attachSystem, vfxBatcher, vfxSimStride } from '../effects/vfxRuntime.js';
import { ParticleSystem, ConstantValue } from 'three.quarks';
import { QuarksTrail } from '../effects/vfx.js';
import { LONGBOW_CONFIG } from '../projectiles/longbowConfig.js';

vi.mock('../effects/glowTexture.js', () => ({
  getGlowTexture: (): THREE.Texture => new THREE.Texture(),
  getPuffTexture: (): THREE.Texture => new THREE.Texture(),
}));

describe('longbow trail emission', (): void => {
  it('emits live particles on a fast arrow flight', (): void => {
    const scene = new THREE.Scene();
    initVfx(scene);
    const dummyMat = new THREE.MeshBasicMaterial();
    for (let i = 0; i < 420; i += 1) {
      attachSystem(new ParticleSystem({ duration: 1, looping: true, emissionOverTime: new ConstantValue(0), emissionOverDistance: new ConstantValue(0), material: dummyMat, worldSpace: true }));
    }
    expect(vfxSimStride(vfxBatcher()!.systemToBatchIndex.size)).toBe(4);
    const pos = new THREE.Vector3(0, 30, 0);
    const vel = new THREE.Vector3(0, 0, 150);
    let age = 0;
    const trail = new QuarksTrail({ config: LONGBOW_CONFIG, pos, vel, age: (): number => age });
    const dt = 1 / 20;
    let peak = 0;
    for (let f = 0; f < 60; f += 1) {
      age += dt;
      pos.addScaledVector(vel, dt);
      trail.emitSegment(dt);
      updateVfx(dt, pos);
      const { ps } = trail as unknown as { ps: { particleNum: number } | null };
      peak = Math.max(peak, ps?.particleNum ?? 0);
    }
    trail.dispose();
    expect(peak).toBeGreaterThanOrEqual(4);
  });
});
