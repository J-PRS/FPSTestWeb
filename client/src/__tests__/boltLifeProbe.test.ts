/* Probe: does a bolt-speed straight flight keep its ribbon alive for the
 * whole flight, or does the strip die early? Logs count/lod/fade states. */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { RibbonTrail } from '../effects/RibbonTrail.js';

describe('bolt ribbon longevity probe', (): void => {
  it('tracks sample count + visibility across 3s of 120m/s flight', (): void => {
    const scene = new THREE.Scene();
    const rt = RibbonTrail.acquire(scene, { color: 0xFF_77_33, width: 0.55, life: 0.3, billboard: true, tag: 'bolt-probe' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inner = rt as any;
    const pos = new THREE.Vector3(0, 30, 0);
    const vel = new THREE.Vector3(0, 0, 120);
    const cam = new THREE.Vector3(0, 30, 0);
    const dt = 1 / 60;
    const log: string[] = [];
    for (let f = 0; f < 180; f += 1) {
      pos.addScaledVector(vel, dt);
      rt.push(pos, vel);
      rt.update(dt, cam);
      if (f % 20 === 0 || f === 179) {
        log.push(`f=${f} t=${(f * dt).toFixed(2)}s count=${inner.count} liveFrom=${inner.liveFrom} lod=${inner.lodScale?.toFixed(2)} emitScale=${inner.emitScale?.toFixed(2)} pushed=${inner.pushed} starved=${inner.starvedPushes}`);
      }
    }
    console.log(`[boltProbe]\n${  log.join('\n')}`);
    expect(inner.count).toBeGreaterThan(0);
    // Regression pin: the distance-LOD floors at 0.35 for main ribbons -
    // a bolt at 200m+ keeps a visible streak instead of scaling to zero
    // width mid-flight ("line trail runs out after a second").
    expect(inner.lodScale).toBeGreaterThanOrEqual(0.35);
    rt.dispose?.();
  });
});
