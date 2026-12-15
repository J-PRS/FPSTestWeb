import { describe, it, expect } from 'vitest';
import * as THREE from 'three';

describe('blast light pool', (): void => {
  it('keeps scene light count constant across spawn/expire cycles', async (): Promise<void> => {
    const { ExplosionLayers } = await import('../effects/explosionLayers.ts');
    const scene = new THREE.Scene();
    const countLights = (): number => {
      let n = 0;
      scene.traverse((o): void => { if ((o as THREE.PointLight).isPointLight) {n += 1;} });
      return n;
    };
    const mk = (): InstanceType<typeof ExplosionLayers> =>
      new ExplosionLayers(scene, null as never, new THREE.Color(), false);
    const a = mk();
    a.spawnLight(new THREE.Vector3(), 0xFF_00_00, 50, 10);
    const afterFirst = countLights();
    const b = mk();
    b.spawnLight(new THREE.Vector3(), 0xFF_00_00, 50, 10);
    expect(countLights()).toBe(afterFirst); // second blast adds NO new light
    // expire both - count must not drop either
    for (let i = 0; i < 40; i += 1) {a.update(0.016); b.update(0.016);}
    expect(countLights()).toBe(afterFirst);
    // pool slots recycle: a third spawn reuses, count still constant
    const c = mk();
    c.spawnLight(new THREE.Vector3(), 0xFF_00_00, 50, 10);
    expect(countLights()).toBe(afterFirst);
  });
});
