/** Triangle-soup static collision - the interior hull layer that
 *  replaces per-primitive AABBs. Boxes cannot represent hollow,
 *  enterable or diagonal geometry (a tower shaft primitive's AABB is a
 *  solid block the size of the building); triangles ARE the geometry,
 *  so doorways, interiors and sloped braces collide exactly as rendered.
 *  Baked offline into world space by _tools/hullbox/tribake.py with
 *  decorative primitives (trim, lights, chamfer-scale chunks) filtered
 *  out - collision hugs structure, ignores grooves.
 *
 *  Data layout: flat Float32Array, 9 floats per triangle (xyz x3).
 *  Both ends load the same bytes - the shared sim IS the parity. */

import type { MoveState as MS } from './movement.ts';

const CELL = 8;

export class TriSolid {
  private readonly cells = new Map<number, number[]>();
  private readonly stamp: Int32Array;
  private queryId = 0;
  readonly triCount: number;

  constructor(readonly data: Float32Array) {
    this.triCount = data.length / 9;
    this.stamp = new Int32Array(this.triCount);
    for (let t = 0; t < this.triCount; t += 1) {
      const o = t * 9;
      const x0 = Math.floor((Math.min(data[o]!, data[o + 3]!, data[o + 6]!) - 1) / CELL);
      const x1 = Math.floor((Math.max(data[o]!, data[o + 3]!, data[o + 6]!) + 1) / CELL);
      const z0 = Math.floor((Math.min(data[o + 2]!, data[o + 5]!, data[o + 8]!) - 1) / CELL);
      const z1 = Math.floor((Math.max(data[o + 2]!, data[o + 5]!, data[o + 8]!) + 1) / CELL);
      for (let x = x0; x <= x1; x += 1) {for (let z = z0; z <= z1; z += 1) {
        const key = x * 4096 + z;
        let list = this.cells.get(key);
        if (!list) {this.cells.set(key, list = []);}
        list.push(t);
      }}
    }
  }

  private gather(x0: number, z0: number, x1: number, z1: number, out: number[]): void {
    this.queryId += 1;
    const id = this.queryId;
    const cx0 = Math.floor(x0 / CELL), cx1 = Math.floor(x1 / CELL);
    const cz0 = Math.floor(z0 / CELL), cz1 = Math.floor(z1 / CELL);
    for (let x = cx0; x <= cx1; x += 1) {for (let z = cz0; z <= cz1; z += 1) {
      const list = this.cells.get(x * 4096 + z);
      if (!list) {continue;}
      for (const t of list) {
        if (this.stamp[t] === id) {continue;}
        this.stamp[t] = id;
        out.push(t);
      }
    }}
  }

  /** Closest point on triangle t to point p, written into out.
   *  Ericson region tests - exact, no iteration. */
  private closestPoint(t: number, px: number, py: number, pz: number, out: { x: number; y: number; z: number }): void {
    const d = this.data;
    const o = t * 9;
    const ax = d[o]!, ay = d[o + 1]!, az = d[o + 2]!;
    const bx = d[o + 3]!, by = d[o + 4]!, bz = d[o + 5]!;
    const cx = d[o + 6]!, cy = d[o + 7]!, cz = d[o + 8]!;
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) {out.x = ax; out.y = ay; out.z = az; return;}
    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) {out.x = bx; out.y = by; out.z = bz; return;}
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3);
      out.x = ax + abx * v; out.y = ay + aby * v; out.z = az + abz * v; return;
    }
    const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) {out.x = cx; out.y = cy; out.z = cz; return;}
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const w = d2 / (d2 - d6);
      out.x = ax + acx * w; out.y = ay + acy * w; out.z = az + acz * w; return;
    }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
      const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
      out.x = bx + (cx - bx) * w; out.y = by + (cy - by) * w; out.z = bz + (cz - bz) * w; return;
    }
    const denom = 1 / (va + vb + vc);
    const v = vb * denom, w = vc * denom;
    out.x = ax + abx * v + acx * w;
    out.y = ay + aby * v + acy * w;
    out.z = az + abz * v + acz * w;
  }

  /** Push a body capsule out of nearby triangles. The capsule is
   *  approximated by overlapping spheres along its axis - exact for
   *  walls/floors, slightly soft on edge-on contacts; upgrade to true
   *  segment-triangle distance if edge chatter ever shows. pos.y is the
   *  EYE point; feet sit `height` below. Velocity into a contact dies
   *  along the contact normal, sliding survives - same contract as the
   *  box layer's resolveBody. */
  resolveBody(s: MS, height: number, r: number, impact?: { v: number }): void {
    const feet = s.pos.y - height;
    for (let pass = 0; pass < 3; pass += 1) {
      _candIdx.length = 0;
      this.gather(s.pos.x - r - 1, s.pos.z - r - 1, s.pos.x + r + 1, s.pos.z + r + 1, _candIdx);
      if (_candIdx.length === 0) {return;}
      let moved = false;
      const nSamples = 4;
      for (let si = 0; si < nSamples; si += 1) {
        const sy = feet + r + (height - 2 * r) * (si / (nSamples - 1));
        for (const t of _candIdx) {
          this.closestPoint(t, s.pos.x, sy, s.pos.z, _scratch);
          const dx = s.pos.x - _scratch.x, dy = sy - _scratch.y, dz = s.pos.z - _scratch.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= r * r || d2 < 1e-12) {continue;}
          const dist = Math.sqrt(d2);
          const pen = r - dist;
          const nx = dx / dist, ny = dy / dist, nz = dz / dist;
          s.pos.x += nx * pen;
          s.pos.y += ny * pen;
          s.pos.z += nz * pen;
          const dot = s.vel.x * nx + s.vel.y * ny + s.vel.z * nz;
          if (dot < 0) {
            if (impact) {impact.v = Math.max(impact.v, -dot);}
            s.vel.x -= nx * dot; s.vel.y -= ny * dot; s.vel.z -= nz * dot;
          }
          moved = true;
        }
      }
      if (!moved) {return;}
    }
  }

  /** Highest triangle surface under (x,z) at or below maxTop - the
   *  walkable-floor answer the ground clamp reads, same contract as
   *  SolidWorld.topAt. -Infinity when no triangle covers the point. */
  topAt(x: number, z: number, maxTop: number): number {
    _candIdx.length = 0;
    this.gather(x - 0.5, z - 0.5, x + 0.5, z + 0.5, _candIdx);
    let best = -Infinity;
    const d = this.data;
    for (const t of _candIdx) {
      const o = t * 9;
      const ax = d[o]!, az = d[o + 2]!, bx = d[o + 3]!, bz = d[o + 5]!, cx = d[o + 6]!, cz = d[o + 8]!;
      // XZ point-in-triangle: same sign of all three edge crosses.
      const c1 = (bx - ax) * (z - az) - (bz - az) * (x - ax);
      const c2 = (cx - bx) * (z - bz) - (cz - bz) * (x - bx);
      const c3 = (ax - cx) * (z - cz) - (az - cz) * (x - cx);
      if (!((c1 >= 0 && c2 >= 0 && c3 >= 0) || (c1 <= 0 && c2 <= 0 && c3 <= 0))) {continue;}
      // Barycentric height in XZ - exact for non-vertical triangles;
      //  vertical ones are walls and never claim floors.
      const ay = d[o + 1]!, by = d[o + 4]!, cyv = d[o + 7]!;
      const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(den) < 1e-9) {continue;}
      const w1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / den;
      const w2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / den;
      const w3 = 1 - w1 - w2;
      const y = w1 * ay + w2 * by + w3 * cyv;
      if (y > best && y <= maxTop) {best = y;}
    }
    return best;
  }

  /** Earliest segment-triangle hit fraction (Moller-Trumbore), or
   *  Infinity. Sweeps for projectiles/LOS run through here. */
  segT(ax: number, ay: number, az: number, dx: number, dy: number, dz: number): number {
    _candIdx.length = 0;
    this.gather(Math.min(ax, ax + dx) - 1, Math.min(az, az + dz) - 1, Math.max(ax, ax + dx) + 1, Math.max(az, az + dz) + 1, _candIdx);
    let best = Infinity;
    const d = this.data;
    const EPS = 1e-9;
    for (const t of _candIdx) {
      const o = t * 9;
      const v0x = d[o]!, v0y = d[o + 1]!, v0z = d[o + 2]!;
      const e1x = d[o + 3]! - v0x, e1y = d[o + 4]! - v0y, e1z = d[o + 5]! - v0z;
      const e2x = d[o + 6]! - v0x, e2y = d[o + 7]! - v0y, e2z = d[o + 8]! - v0z;
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < EPS) {continue;}
      const inv = 1 / det;
      const tx = ax - v0x, ty = ay - v0y, tz = az - v0z;
      const u = (tx * px + ty * py + tz * pz) * inv;
      if (u < -EPS || u > 1 + EPS) {continue;}
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < -EPS || u + v > 1 + EPS) {continue;}
      const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (tt >= 0 && tt <= 1 && tt < best) {best = tt;}
    }
    return best;
  }
}

const _scratch = { x: 0, y: 0, z: 0 };
const _candIdx: number[] = [];
