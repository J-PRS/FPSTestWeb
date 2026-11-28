// Unified world sweep - one swept-segment-vs-terrain primitive serving
// projectiles, LOS probes, blast occlusion and hitscan, whichever world
// the map is. Born from the voxel pilot: today every consumer steps its
// own private ray math, and each divergence between them has been a bug
// class (bots-on-chords vs humans-on-field being the documented one).
// Both implementations are deterministic pure functions of the field/grid.

import { hmHeight, type Heightfield } from './heightfield.ts';
import { sampleSdf, type VoxelGrid } from './voxSurface.ts';
import { dhypot3 } from './dmath.ts';

export interface SweepHit {
  x: number; y: number; z: number;
  /** fraction along the segment, 0..1 */
  t: number;
}

/** Segment vs heightfield - fixed-step march with bisect refinement. Hits
 *  where the line crosses below the surface. `step` trades cost/accuracy;
 *  0.5m matches the finest terrain features a shell cares about. */
export function sweepHeightfield(f: Heightfield, a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, step = 0.5): SweepHit | null {
  const { x: ax, y: ay, z: az } = a;
  const { x: bx, y: by, z: bz } = b;
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len = dhypot3(dx, dy, dz);
  if (len < 1e-9) {return null;}
  const n = Math.max(1, Math.ceil(len / step));
  let prevT = 0;
  let prevAbove = ay - hmHeight(f, ax, az) > 0;
  for (let i = 1; i <= n; i += 1) {
    const t = i / n;
    const x = ax + dx * t, y = ay + dy * t, z = az + dz * t;
    const above = y - hmHeight(f, x, z) > 0;
    if (!above && prevAbove) {
      // crossed into terrain between prevT and t - bisect
      let lo = prevT, hi = t;
      for (let k = 0; k < 10; k += 1) {
        const mid = (lo + hi) / 2;
        const mx = ax + dx * mid, my = ay + dy * mid, mz = az + dz * mid;
        if (my - hmHeight(f, mx, mz) > 0) {lo = mid;} else {hi = mid;}
      }
      return { x: ax + dx * hi, y: ay + dy * hi, z: az + dz * hi, t: hi };
    }
    prevT = t; prevAbove = above;
  }
  return null;
}

/** Segment vs voxel SDF - sphere tracing with a conservative step scale
 *  (the noise-modulated sdf is not a perfect distance field; 0.5 scaling
 *  keeps steps inside the safe region), bisect-refined on contact. */
export function sweepVoxels(g: VoxelGrid, a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): SweepHit | null {
  const { x: ax, y: ay, z: az } = a;
  const { x: bx, y: by, z: bz } = b;
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len = dhypot3(dx, dy, dz);
  if (len < 1e-9) {return null;}
  const ux = dx / len, uy = dy / len, uz = dz / len;
  const SCALE = 0.5;
  let traveled = 0;
  let prevD = sampleSdf(g, ax, ay, az);
  if (prevD < 0) {return { x: ax, y: ay, z: az, t: 0 };} // starts inside
  const minStep = g.cell * 0.25;
  while (traveled < len) {
    const stepLen = Math.max(Math.abs(prevD) * SCALE, minStep);
    const next = Math.min(len, traveled + stepLen);
    const x = ax + ux * next, y = ay + uy * next, z = az + uz * next;
    const d = sampleSdf(g, x, y, z);
    if (d < 0) {
      // crossed between traveled and next - bisect
      let lo = traveled, hi = next;
      for (let k = 0; k < 10; k += 1) {
        const mid = (lo + hi) / 2;
        if (sampleSdf(g, ax + ux * mid, ay + uy * mid, az + uz * mid) < 0) {hi = mid;} else {lo = mid;}
      }
      return { x: ax + ux * hi, y: ay + uy * hi, z: az + uz * hi, t: hi / len };
    }
    traveled = next;
    prevD = d;
  }
  return null;
}
