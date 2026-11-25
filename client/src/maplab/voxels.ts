// Naive surface nets mesher over a signed-distance lattice, plus the maplab
// demo volume: the SAME baked heightfield as the plane view, re-expressed as
// an SDF so voxel-only topology (carved cave, arch, floaters) can exist.
// Visual-only prototype — no physics, no netcode. sign convention: sdf < 0 = solid.

import { hmHeight, type Heightfield } from '../../../shared/heightfield.js';

export interface VoxelGrid {
  sdf: Float32Array;
  nx: number; ny: number; nz: number;
  cell: number;
  ox: number; oy: number; oz: number;
  features?: { hill: [number, number, number]; valley: [number, number, number] };
}

export interface VoxelMeshData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  verts: number;
  tris: number;
  ms: number;
}

// corner offsets in x + 2y + 4z bit order
const CORNERS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
  [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
];
const EDGES: readonly (readonly [number, number])[] = [
  [0, 1], [2, 3], [4, 5], [6, 7],   // x-dir
  [0, 2], [1, 3], [4, 6], [5, 7],   // y-dir
  [0, 4], [1, 5], [2, 6], [3, 7],   // z-dir
];

const idx3 = (x: number, y: number, z: number, nx: number, ny: number): number =>
  x + nx * (y + ny * z);

/** Mesh an SDF lattice with naive surface nets. Boundary-layer quads are
 * dropped (no rim stitch) — fine for a demo volume embedded in terrain. */
export function meshSurfaceNets(g: VoxelGrid): VoxelMeshData {
  const t0 = performance.now();
  const { sdf, nx, ny, nz, cell, ox, oy, oz } = g;
  const ncx = nx - 1, ncy = ny - 1, ncz = nz - 1;
  const cellVert = new Int32Array(ncx * ncy * ncz).fill(-1);
  const pos: number[] = [];
  const cvals = new Float32Array(8);

  // pass 1: one vertex per sign-changing cell, at the mean of edge crossings
  for (let cz = 0; cz < ncz; cz += 1) {
    for (let cy = 0; cy < ncy; cy += 1) {
      for (let cx = 0; cx < ncx; cx += 1) {
        let mask = 0;
        for (let c = 0; c < 8; c += 1) {
          const v = sdf[idx3(cx + CORNERS[c][0], cy + CORNERS[c][1], cz + CORNERS[c][2], nx, ny)];
          cvals[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let px = 0, py = 0, pz = 0, n = 0;
        for (const [a, b] of EDGES) {
          const va = cvals[a], vb = cvals[b];
          if ((va < 0) === (vb < 0)) continue;
          const t = va / (va - vb);
          px += CORNERS[a][0] + (CORNERS[b][0] - CORNERS[a][0]) * t;
          py += CORNERS[a][1] + (CORNERS[b][1] - CORNERS[a][1]) * t;
          pz += CORNERS[a][2] + (CORNERS[b][2] - CORNERS[a][2]) * t;
          n += 1;
        }
        pos.push(ox + (cx + px / n) * cell, oy + (cy + py / n) * cell, oz + (cz + pz / n) * cell);
        cellVert[idx3(cx, cy, cz, ncx, ncy)] = pos.length / 3 - 1;
      }
    }
  }

  // normals: central-difference gradient of the lattice at the nearest sample
  const grad = (x: number, y: number, z: number, out: [number, number, number]): void => {
    const x0 = x > 0 ? -1 : 0, x1 = x < nx - 1 ? 1 : 0;
    const y0 = y > 0 ? -1 : 0, y1 = y < ny - 1 ? 1 : 0;
    const z0 = z > 0 ? -1 : 0, z1 = z < nz - 1 ? 1 : 0;
    out[0] = (sdf[idx3(x + x1, y, z, nx, ny)] - sdf[idx3(x + x0, y, z, nx, ny)]) / ((x1 - x0) * cell);
    out[1] = (sdf[idx3(x, y + y1, z, nx, ny)] - sdf[idx3(x, y + y0, z, nx, ny)]) / ((y1 - y0) * cell);
    out[2] = (sdf[idx3(x, y, z + z1, nx, ny)] - sdf[idx3(x, y, z + z0, nx, ny)]) / ((z1 - z0) * cell);
  };
  const nrm = new Float32Array(pos.length);
  const gv: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < pos.length / 3; i += 1) {
    const lx = Math.min(nx - 2, Math.max(0, Math.round((pos[i * 3] - ox) / cell)));
    const ly = Math.min(ny - 2, Math.max(0, Math.round((pos[i * 3 + 1] - oy) / cell)));
    const lz = Math.min(nz - 2, Math.max(0, Math.round((pos[i * 3 + 2] - oz) / cell)));
    grad(lx, ly, lz, gv);
    const len = Math.hypot(gv[0], gv[1], gv[2]) || 1;
    nrm[i * 3] = gv[0] / len; nrm[i * 3 + 1] = gv[1] / len; nrm[i * 3 + 2] = gv[2] / len;
  }

  // pass 2: one quad per sign-flipping lattice edge, from the 4 cells sharing it
  const ind: number[] = [];
  const quad = (cells: (number)[]): void => {
    if (cells.some((c) => c < 0)) return;
    const [a, b, c, d] = cells;
    ind.push(a, b, c, a, c, d);
  };
  const emit = (x: number, y: number, z: number, axis: 0 | 1 | 2): void => {
    const a = sdf[idx3(x, y, z, nx, ny)];
    const b = sdf[idx3(x + (axis === 0 ? 1 : 0), y + (axis === 1 ? 1 : 0), z + (axis === 2 ? 1 : 0), nx, ny)];
    if ((a < 0) === (b < 0)) return;
    // the 4 cells around the edge: offsets in the plane perpendicular to the axis
    const cells: number[] = [];
    for (let u = -1; u <= 0; u += 1) {
      for (let v = -1; v <= 0; v += 1) {
        const ccx = x + (axis === 1 ? u : axis === 2 ? v : 0);
        const ccy = y + (axis === 0 ? u : axis === 2 ? u : 0);
        const ccz = z + (axis === 0 ? v : axis === 1 ? v : 0);
        if (ccx < 0 || ccy < 0 || ccz < 0 || ccx >= ncx || ccy >= ncy || ccz >= ncz) return; // boundary: drop
        cells.push(cellVert[idx3(ccx, ccy, ccz, ncx, ncy)]);
      }
    }
    // winding: solid at edge start (a<0) faces one way, air at start the other —
    // flip by swapping the two middle verts of the quad ordering.
    if (a < 0) quad([cells[0], cells[1], cells[3], cells[2]]);
    else quad([cells[0], cells[2], cells[3], cells[1]]);
  };
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        if (x < nx - 1) emit(x, y, z, 0);
        if (y < ny - 1) emit(x, y, z, 1);
        if (z < nz - 1) emit(x, y, z, 2);
      }
    }
  }

  // winding fix: a quad whose geometric normal opposes the mean vertex normal
  // gets flipped — watertight-proof regardless of axis-ordering mistakes above
  for (let t = 0; t < ind.length; t += 3) {
    const [i0, i1, i2] = [ind[t], ind[t + 1], ind[t + 2]];
    const ax = pos[i0 * 3], ay = pos[i0 * 3 + 1], az = pos[i0 * 3 + 2];
    const e1x = pos[i1 * 3] - ax, e1y = pos[i1 * 3 + 1] - ay, e1z = pos[i1 * 3 + 2] - az;
    const e2x = pos[i2 * 3] - ax, e2y = pos[i2 * 3 + 1] - ay, e2z = pos[i2 * 3 + 2] - az;
    const nxv = e1y * e2z - e1z * e2y, nyv = e1z * e2x - e1x * e2z, nzv = e1x * e2y - e1y * e2x;
    const dot = nxv * nrm[i0 * 3] + nyv * nrm[i0 * 3 + 1] + nzv * nrm[i0 * 3 + 2];
    if (dot < 0) { ind[t + 1] = i2; ind[t + 2] = i1; }
  }

  return {
    positions: new Float32Array(pos),
    normals: nrm,
    indices: new Uint32Array(ind),
    verts: pos.length / 3,
    tris: ind.length / 3,
    ms: performance.now() - t0,
  };
}

/** capsule (segment ab, radius r) signed distance — negative inside */
function capsule(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const len2 = abx * abx + aby * aby + abz * abz || 1e-9;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / len2));
  const dx = apx - abx * t, dy = apy - aby * t, dz = apz - abz * t;
  return Math.hypot(dx, dy, dz) - r;
}

export interface DemoVoxelOpts {
  field: Heightfield;
  ws: number;
  cell: number;
  cave: boolean;
  arch: boolean;
  floaters: boolean;
}

/** Build the demo volume: heightfield-as-SDF base + voxel-only features. */
export function buildDemoGrid(o: DemoVoxelOpts): VoxelGrid {
  const { field, ws, cell } = o;
  // scan terrain height range at lattice stride for the vertical bounds
  let hMin = Infinity, hMax = -Infinity;
  for (let z = -ws / 2; z <= ws / 2; z += 16) {
    for (let x = -ws / 2; x <= ws / 2; x += 16) {
      const h = hmHeight(field, x, z);
      if (h < hMin) hMin = h;
      if (h > hMax) hMax = h;
    }
  }
  const headroom = 80; // arches + floaters live above the highest terrain
  const oy = hMin - 12;
  const ny = Math.ceil((hMax + headroom - oy) / cell) + 1;
  const nx = Math.ceil(ws / cell) + 1;
  const nz = nx;
  const ox = -ws / 2, oz = -ws / 2;
  const sdf = new Float32Array(nx * ny * nz);

  // feature placement derived from the actual terrain, not constants:
  // cave through the tallest hill in the central half; arch across the
  // deepest valley within 300m of center; floaters over the flattest area.
  let hillX = 0, hillZ = 0, hillH = -Infinity;
  let valX = 0, valZ = 0, valH = Infinity;
  for (let z = -ws / 4; z <= ws / 4; z += 24) {
    for (let x = -ws / 4; x <= ws / 4; x += 24) {
      const h = hmHeight(field, x, z);
      if (h > hillH) { hillH = h; hillX = x; hillZ = z; }
      const d = Math.hypot(x, z);
      if (d < 300 && h < valH) { valH = h; valX = x; valZ = z; }
    }
  }

  // carve path: a sine curve through the hill, gently descending for skiability
  const cavePts: [number, number, number][] = [];
  if (o.cave) {
    // path hugs the terrain underside at fixed depth — a horizontal path would
    // gash open where the hill falls away. ends taper to depth 0 = skiable mouths.
    const span = 260;
    for (let t = -span / 2; t <= span / 2; t += 8) {
      const x = hillX + t;
      const z = hillZ + Math.sin(t / 55) * 40;
      const ramp = Math.min(1, (span / 2 - Math.abs(t)) / 40); // 0 at mouths, 1 inside
      cavePts.push([x, hmHeight(field, x, z) - 9 * ramp - 2 * ramp, z]);
    }
  }
  // arch: quarter-circle-ish bent beam across the valley, ski-under-able
  const archPts: [number, number, number][] = [];
  if (o.arch) {
    const span = 90, rise = 42;
    for (let t = 0; t <= 1.001; t += 0.1) {
      const a = t * Math.PI;
      archPts.push([
        valX - span / 2 + t * span,
        valH + Math.sin(a) * rise + 2,
        valZ + Math.cos(a * 0.7) * 8,
      ]);
    }
  }
  // floaters: flattened ellipsoids 45-70m up, near center
  const floaters: [number, number, number, number, number, number][] = o.floaters
    ? [[hillX * 0.3, hMax + 30, hillZ * 0.3, 34, 9, 26], [-hillX * 0.4, hMax + 52, -hillZ * 0.25, 20, 6, 20]]
    : [];

  const lx = (x: number): number => ox + x * cell;
  const ly = (y: number): number => oy + y * cell;
  const lz = (z: number): number => oz + z * cell;
  for (let z = 0; z < nz; z += 1) {
    const wz = lz(z);
    for (let y = 0; y < ny; y += 1) {
      const wy = ly(y);
      for (let x = 0; x < nx; x += 1) {
        sdf[idx3(x, y, z, nx, ny)] = wy - hmHeight(field, lx(x), wz); // negative below surface = solid
      }
    }
  }

  // feature passes iterate only the lattice points inside the shape's padded
  // bbox — full-lattice capsule loops would make rebuilds take minutes
  const eachInBox = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, fn: (wx: number, wy: number, wz: number, i: number) => void): void => {
    const ix0 = Math.max(0, Math.floor((x0 - ox) / cell)), ix1 = Math.min(nx - 1, Math.ceil((x1 - ox) / cell));
    const iy0 = Math.max(0, Math.floor((y0 - oy) / cell)), iy1 = Math.min(ny - 1, Math.ceil((y1 - oy) / cell));
    const iz0 = Math.max(0, Math.floor((z0 - oz) / cell)), iz1 = Math.min(nz - 1, Math.ceil((z1 - oz) / cell));
    for (let z = iz0; z <= iz1; z += 1) {
      for (let y = iy0; y <= iy1; y += 1) {
        for (let x = ix0; x <= ix1; x += 1) {
          fn(lx(x), ly(y), lz(z), idx3(x, y, z, nx, ny));
        }
      }
    }
  };
  const rCave = 7, rArch = 5.5;
  for (let i = 0; i + 1 < cavePts.length; i += 1) {
    const [ax, ay, az] = cavePts[i], [bx, by, bz] = cavePts[i + 1];
    const p = rCave + cell;
    eachInBox(Math.min(ax, bx) - p, Math.min(ay, by) - p, Math.min(az, bz) - p, Math.max(ax, bx) + p, Math.max(ay, by) + p, Math.max(az, bz) + p,
      (wx, wy, wz, ii): void => {
        // carve: air wins → s = max(s, -capsule)
        const c = capsule(wx, wy, wz, ax, ay, az, bx, by, bz, rCave);
        if (-c > sdf[ii]) sdf[ii] = -c;
      });
  }
  for (let i = 0; i + 1 < archPts.length; i += 1) {
    const [ax, ay, az] = archPts[i], [bx, by, bz] = archPts[i + 1];
    const p = rArch + cell;
    eachInBox(Math.min(ax, bx) - p, Math.min(ay, by) - p, Math.min(az, bz) - p, Math.max(ax, bx) + p, Math.max(ay, by) + p, Math.max(az, bz) + p,
      (wx, wy, wz, ii): void => {
        // union: solid wins → s = min(s, capsule)
        const c = capsule(wx, wy, wz, ax, ay, az, bx, by, bz, rArch);
        if (c < sdf[ii]) sdf[ii] = c;
      });
  }
  for (const [fx, fy, fz, rx, ry, rz] of floaters) {
    const rMax = Math.max(rx, ry, rz) + cell;
    eachInBox(fx - rMax, fy - rMax, fz - rMax, fx + rMax, fy + rMax, fz + rMax,
      (wx, wy, wz, ii): void => {
        const dx = (wx - fx) / rx, dy = (wy - fy) / ry, dz = (wz - fz) / rz;
        const e = (Math.hypot(dx, dy, dz) - 1) * Math.min(rx, ry, rz);
        if (e < sdf[ii]) sdf[ii] = e;
      });
  }
  return { sdf, nx, ny, nz, cell, ox, oy, oz, features: { hill: [hillX, hillH, hillZ], valley: [valX, valH, valZ] } };
}
