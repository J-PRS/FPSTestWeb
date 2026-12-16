import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { Projectile } from '../projectiles/Projectile.js';
import { LONGBOW_CONFIG } from '../projectiles/longbowConfig.js';

// Plane sloping gently downhill until x=1.1, then dropping fast - a
// grazing arrow contacts on the shallow part, then the embed slide
// carries its tip forward over the fast-dropping part: without the
// terrain clamp the corpse hovers.
const kinkedTerrain = {
  getHeight: (x: number, _z: number): number => (x <= 1.1 ? -0.1 * x : -0.11 - 1 * (x - 1.1)),
} as never;

function fireGrazingArrow(): Projectile {
  const scene = new THREE.Scene();
  // dir (-12/60 vertical ratio) descends faster than the shallow slope
  // (-0.1) but far slower than the kinked drop (-1.0) beyond x=1.1.
  const p = new Projectile(scene, new THREE.Vector3(0, 0.1, 0), new THREE.Vector3(60, -12, 0), new THREE.Vector3(), LONGBOW_CONFIG);
  p.spawnedThisFrame = false;
  for (let i = 0; i < 30 && !p.exploded; i += 1) {p.update(1 / 60, kinkedTerrain);}
  return p;
}

describe('terrain-embedded arrows', (): void => {
  it('ends the spawn fade-in so the planted corpse renders opaque', (): void => {
    const p = fireGrazingArrow();
    expect(p.exploded).toBe(true);
    // Embedded shells never run the updateMesh fade progression - an
    // arrow planting inside its 0.05s fade window kept the cloned
    // near-zero-opacity material forever (the invisible-arrow bug).
    expect((p.mesh as { __fade?: unknown }).__fade).toBeUndefined();
    expect((p.mesh.material as THREE.Material).transparent).not.toBe(true);
    p.dispose();
  });

  it('drops the corpse onto downhill dirt instead of hovering past a crest', (): void => {
    const p = fireGrazingArrow();
    expect(p.exploded).toBe(true);
    const groundY = kinkedTerrain.getHeight(p.mesh.position.x, p.mesh.position.z) as number;
    // Hovers are the bug; slight burial is the design. The tip must sit
    // at or below the surface, never above it.
    expect(p.mesh.position.y).toBeLessThanOrEqual(groundY + 1e-3);
    expect(p.mesh.position.y).toBeGreaterThan(groundY - 0.5);
    p.dispose();
  });
});
