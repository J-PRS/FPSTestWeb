import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { Projectile } from '../projectiles/Projectile.js';
import { LONGBOW_CONFIG } from '../projectiles/longbowConfig.js';

// Plane sloping gently downhill until x=1.1, then dropping fast - a
// grazing arrow contacts on the shallow part, then the embed slide
// carries its tip forward over the fast-dropping part: without the
// terrain clamp the corpse hovers.
const kinked = (x: number, _z: number): number => (x <= 1.1 ? -0.1 * x : -0.11 - 1 * (x - 1.1));
const kinkedTerrain = { getHeight: kinked } as never;

function fireGrazingArrow(): Projectile {
  const scene = new THREE.Scene();
  // dir (-12/60 vertical ratio) descends faster than the shallow slope
  // (-0.1) but far slower than the kinked drop (-1.0) beyond x=1.1.
  const p = new Projectile(scene, new THREE.Vector3(0, 0.1, 0), new THREE.Vector3(55, -35, 0), new THREE.Vector3(), LONGBOW_CONFIG);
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

  it('crests stick shallow at the contact instead of sliding off downhill', (): void => {
    const p = fireGrazingArrow();
    expect(p.exploded).toBe(true);
    // Over a dropoff the dirt ENDS along the flight line - deep burial is
    // geometrically impossible and driving forward only slides the corpse
    // off the crest it hit. The honest invariant: the shaft still crosses
    // the surface (stuck, not floating) and the plant stays near the
    // contact point instead of migrating over the drop.
    const x = crossingAlongShaft(p, kinked);
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(0.6);
    expect(p.pos.x - p.hitPoint.x).toBeLessThan(0.8);
    p.dispose();
  });
});

const flat = { getHeight: (): number => 0 } as never;
// Smooth bumps - the case that broke angle-invariance: terrain height
// varies along the shaft's horizontal span.
const bumpy = { getHeight: (x: number, z: number): number => 0.35 * Math.sin(x * 0.9) * Math.cos(z * 0.7) } as never;

function fireAt(dir: THREE.Vector3, terrain: never, start = new THREE.Vector3(0, 4, 0)): Projectile {
  const scene = new THREE.Scene();
  const p = new Projectile(scene, start, dir, new THREE.Vector3(), LONGBOW_CONFIG);
  p.spawnedThisFrame = false;
  for (let i = 0; i < 240 && !p.exploded; i += 1) {p.update(1 / 60, terrain);}
  return p;
}

/** Shaft-distance behind the tip where the surface crossing sits -
 *  the design constant is EMBED_DEPTH no matter the impact angle. */
function crossingAlongShaft(p: Projectile, heightAt: (x: number, z: number) => number): number {
  const dir = p.vel.clone().normalize();
  const pt = new THREE.Vector3();
  for (let x = 0; x <= 1.31; x += 0.02) {
    pt.copy(p.pos).addScaledVector(dir, -x);
    if (x > 0 && pt.y > heightAt(pt.x, pt.z)) {return x;}
  }
  return -1; // never surfaced inside the scan window
}

describe('embed burial angle-invariance', (): void => {
  it.each([
    ['steep', new THREE.Vector3(4, -60, 0)],
    ['45deg', new THREE.Vector3(40, -40, 0)],
    ['moderate', new THREE.Vector3(50, -30, 0)],
  ])('flat terrain, %s impact: crossing sits at EMBED_DEPTH', (_label, dir): void => {
    const p = fireAt(dir, flat);
    expect(p.exploded).toBe(true);
    const x = crossingAlongShaft(p, (): number => 0);
    expect(x).toBeGreaterThan(0.28);
    expect(x).toBeLessThan(0.55);
    p.dispose();
  });

  it('flat terrain, shallow graze: no plant at all - skips read as skips', (): void => {
    const p = fireAt(new THREE.Vector3(60, -10, 0), flat);
    expect(p.exploded).toBe(true);
    // cosImpact 0.16 at this angle - below the 0.45 cutoff. A graze that
    // cannot bury honestly must not leave a flat-lying corpse.
    expect(p.glue.embedded).toBe(false);
    p.dispose();
  });

  it('flat terrain, cutoff edge: 30deg plants, 20deg does not', (): void => {
    const plant = fireAt(new THREE.Vector3(85.5, -50, 0), flat); // 30.4deg off surface
    expect(plant.glue.embedded).toBe(true);
    plant.dispose();
    const skip = fireAt(new THREE.Vector3(94, -34.2, 0), flat); // 20deg off surface
    expect(skip.glue.embedded).toBe(false);
    skip.dispose();
  });

  it('curved terrain: steep and grazing bury the same length', (): void => {
    const heightAt = (x: number, z: number): number => 0.35 * Math.sin(x * 0.9) * Math.cos(z * 0.7);
    for (const dir of [new THREE.Vector3(4, -60, 0), new THREE.Vector3(50, -30, 0)]) {
      const p = fireAt(dir, bumpy, new THREE.Vector3(0, 4, 0));
      expect(p.exploded).toBe(true);
      const x = crossingAlongShaft(p, heightAt);
      // Curved dirt can't be exact - but it must read the same ballpark:
      // never the almost-fully-sunk nor the tip-visible flat-lie.
      expect(x).toBeGreaterThan(0.2);
      expect(x).toBeLessThan(0.8);
      p.dispose();
    }
  });
});
