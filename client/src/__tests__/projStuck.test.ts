import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { Projectile } from '../projectiles/Projectile.js';
import { STICKY_CONFIG } from '../projectiles/stickyConfig.js';

const flatTerrain = { getHeight: (): number => -1000 } as never;

describe('stuck projectile rendering', (): void => {
  it('a victim-riding sticky draws at the victim anchor in the same frame', (): void => {
    const scene = new THREE.Scene();
    const victim = new THREE.Vector3(10, 50, 0);
    const remotes = new Map([['victim', victim]]);
    const p = new Projectile(scene, new THREE.Vector3(0, 50, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(), STICKY_CONFIG);
    p.spawnedThisFrame = false;
    p.renderOffset.set(0.5, -0.25, 0.5); // live replicas carry a fading muzzle splice

    p.stickAt(new THREE.Vector3(10, 50.5, 0), undefined, 'victim', remotes);
    expect(p.mesh.position.distanceTo(p.pos)).toBeLessThan(1e-6);
    victim.x += 3;
    p.update(1 / 60, flatTerrain);

    expect(p.pos.x).toBeCloseTo(13, 6);
    expect(p.mesh.position.distanceTo(p.pos)).toBeLessThan(1e-6);
    p.dispose();
  });
});
