// VoxelMoveSurface + lattice SDF primitives - the voxel half of the move
// surface contract. Lives in shared/ because collision geometry is sim
// truth: whatever implements MoveSurface belongs beside movement.ts, not
// in a client lab. sign convention: sdf < 0 = solid.

import type { MoveSurface, MoveState, Vec3Like } from './movement.ts';
import { dhypot3 } from './dmath.ts';

export interface VoxelGrid {
  sdf: Float32Array;
  nx: number; ny: number; nz: number;
  cell: number;
  ox: number; oy: number; oz: number;
  features?: { hill: [number, number, number]; valley: [number, number, number] };
}

/** trilinear sample of the lattice at world coords - sdf<0 = solid */
export function sampleSdf(g: VoxelGrid, wx: number, wy: number, wz: number): number {
  const fx = (wx - g.ox) / g.cell, fy = (wy - g.oy) / g.cell, fz = (wz - g.oz) / g.cell;
  const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= g.nx - 1 || iy >= g.ny - 1 || iz >= g.nz - 1) {
    // outside the lattice: horizontally open air above/beside, solid below the
    // floor plane so the sim never falls through the world edge
    return wy < g.oy ? -1 : 1;
  }
  const tx = fx - ix, ty = fy - iy, tz = fz - iz;
  const { sdf, nx, ny } = g;
  const at = (x: number, y: number, z: number): number => sdf[x + nx * (y + ny * z)]!;
  const c00 = at(ix, iy, iz) + (at(ix + 1, iy, iz) - at(ix, iy, iz)) * tx;
  const c10 = at(ix, iy + 1, iz) + (at(ix + 1, iy + 1, iz) - at(ix, iy + 1, iz)) * tx;
  const c01 = at(ix, iy, iz + 1) + (at(ix + 1, iy, iz + 1) - at(ix, iy, iz + 1)) * tx;
  const c11 = at(ix, iy + 1, iz + 1) + (at(ix + 1, iy + 1, iz + 1) - at(ix, iy + 1, iz + 1)) * tx;
  const c0 = c00 + (c10 - c00) * ty;
  const c1 = c01 + (c11 - c01) * ty;
  return c0 + (c1 - c0) * tz;
}

function gradSdf(g: VoxelGrid, wx: number, wy: number, wz: number, out: Vec3Like): Vec3Like {
  const e = g.cell * 0.5;
  out.x = (sampleSdf(g, wx + e, wy, wz) - sampleSdf(g, wx - e, wy, wz)) / (2 * e);
  out.y = (sampleSdf(g, wx, wy + e, wz) - sampleSdf(g, wx, wy - e, wz)) / (2 * e);
  out.z = (sampleSdf(g, wx, wy, wz + e) - sampleSdf(g, wx, wy, wz - e)) / (2 * e);
  return out;
}

export class VoxelMoveSurface implements MoveSurface {
  constructor(private g: VoxelGrid) {}

  /** Highest zero-crossing at (x,z) at or below maxTop - scan down in
   * half-cell steps, bisect the bracket. Unbounded scan falls to the lattice
   * floor; the heightfield worlds answer -inf outside, here the floor plane
   * is solid so there's always an answer. */
  getHeight(x: number, z: number, maxTop?: number): number {
    const { g } = this;
    const top = Math.min(maxTop ?? Infinity, g.oy + (g.ny - 1) * g.cell);
    const bottom = g.oy;
    const step = g.cell * 0.5;
    let prevY = top;
    let prevV = sampleSdf(g, x, top, z);
    for (let y = top - step; y >= bottom; y -= step) {
      const v = sampleSdf(g, x, y, z);
      if (v < 0 && prevV >= 0) {
        // air→solid transition between prevY (air) and y (solid): bisect
        let hi = prevY, lo = y;
        for (let i = 0; i < 8; i += 1) {
          const mid = (hi + lo) / 2;
          if (sampleSdf(g, x, mid, z) < 0) {lo = mid;} else {hi = mid;}
        }
        return hi;
      }
      prevY = y; prevV = v;
    }
    return bottom; // solid all the way - shouldn't happen under a walker
  }

  getNormal(x: number, z: number, out: Vec3Like, maxTop?: number): Vec3Like {
    const h = this.getHeight(x, z, maxTop);
    gradSdf(this.g, x, h, z, out);
    const len = dhypot3(out.x, out.y, out.z) || 1;
    out.x /= len; out.y /= len; out.z /= len;
    // gradient points INTO air (sdf grows outward); ground normal points up-ish
    if (out.y < 0) { out.x = -out.x; out.y = -out.y; out.z = -out.z; }
    return out;
  }

  /** capsule push-out: sample feet/waist/head; while any sample is inside
   * solid, walk the position along the gradient by the penetration depth.
   * sdf≈distance so one iteration usually resolves; iterate for corners. */
  resolveBody(s: MoveState, height: number): void {
    // pos.y IS the eye; feet are pos.y - height. the capsule is inflated by
    // its radius: sdf is ≈distance-to-surface so penetration is r - v
    const { g } = this;
    const r = 0.45;
    const n = { x: 0, y: 0, z: 0 };
    for (let iter = 0; iter < 4; iter += 1) {
      let worst = r;
      let hitY = 0;
      for (const off of [-height + 0.4, -height * 0.5, -0.3]) {
        const v = sampleSdf(g, s.pos.x, s.pos.y + off, s.pos.z);
        if (v < worst) { worst = v; hitY = s.pos.y + off; }
      }
      if (worst >= r) {return;}
      gradSdf(g, s.pos.x, hitY, s.pos.z, n);
      const len = dhypot3(n.x, n.y, n.z);
      if (len < 1e-6) { s.pos.y += (r - worst) + 0.02; continue; } // degenerate: straight up
      const push = ((r - worst) + 0.02) / len;
      s.pos.x += n.x * push;
      s.pos.y += n.y * push;
      s.pos.z += n.z * push;
      // kill velocity into the face, same contract as the structure resolver
      const dot = s.vel.x * (n.x / len) + s.vel.y * (n.y / len) + s.vel.z * (n.z / len);
      if (dot < 0) {
        s.vel.x -= (n.x / len) * dot;
        s.vel.y -= (n.y / len) * dot;
        s.vel.z -= (n.z / len) * dot;
      }
    }
  }
}
