/* Regression pin for the emission-distribution patch: bolt-speed shells
 * (120m/s) must deposit particles ALONG the traveled segment, not piled
 * at the per-tick emitter position. Unpatched quarks: peakClump 7,
 * meanNN 0.18m. Patched: peakClump 3 (legit density), meanNN 0.67m. */
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { initVfx, updateVfx } from '../effects/vfxRuntime.js';
import { QuarksTrail } from '../effects/vfx.js';
import { RKT_CONFIG } from '../projectiles/rocketLauncherConfig.js';

vi.mock('../effects/glowTexture.js', () => ({
  getGlowTexture: (): THREE.Texture => new THREE.Texture(),
  getPuffTexture: (): THREE.Texture => new THREE.Texture(),
}));

describe('trail emission distribution @120m/s', (): void => {
  it('logs spacing stats', (): void => {
    const scene = new THREE.Scene();
    initVfx(scene);
    const pos = new THREE.Vector3(0, 30, 0);
    const vel = new THREE.Vector3(0, 0, 120);
    let age = 0;
    const trail = new QuarksTrail({ config: RKT_CONFIG, pos, vel, age: (): number => age });
    const dt = 1 / 60;
    const { ps } = (trail as unknown as { ps: { particles: { position: THREE.Vector3 }[] } });
    let peakClump = 0;
    let nnSum = 0; let nnN = 0;
    for (let f = 0; f < 120; f += 1) {
      age += dt;
      pos.addScaledVector(vel, dt);
      trail.emitSegment(dt);
      updateVfx(dt, pos);
      const pts: THREE.Vector3[] = [];
      for (const p of ps.particles) { if (p.position) { pts.push(p.position); } }
      for (let i = 0; i < pts.length; i += 1) {
        let c = 0; let nn = Infinity;
        for (let j = 0; j < pts.length; j += 1) {
          if (i === j) { continue; }
          const d2 = pts[i]!.distanceToSquared(pts[j]!);
          if (d2 < 0.36) { c += 1; }
          if (d2 < nn) { nn = d2; }
        }
        if (c > peakClump) { peakClump = c; }
        if (Number.isFinite(nn)) { nnSum += Math.sqrt(nn); nnN += 1; }
      }
    }
    const meanNN = nnSum / Math.max(1, nnN);
    console.log(`[trailSpread] peakClump=${peakClump} meanNN=${meanNN.toFixed(3)}m`);
    expect(peakClump).toBeLessThanOrEqual(4);
    expect(meanNN).toBeGreaterThan(0.4);
  });
});
