// Naive surface nets mesher over a signed-distance lattice, plus the maplab
// procedural voxel map generator: the SAME baked heightfield as the plane
// view as the base SDF, upgraded with stateless-noise techniques - density
// modulation (overhangs/shelves), isosurface-intersection cave tunnels,
// parametric arch + hoodoo pillars. Visual-only prototype - no physics, no
// netcode. sign convention: sdf < 0 = solid.

import { hmHeight, type Heightfield } from '../../../shared/heightfield.js';
import type { VoxelGrid } from '../../../shared/voxSurface.js';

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

/** One cell's crossing mean in cell units, or null when the cell is
 *  uniformly solid/air (no surface). */
function cellCrossing(g: VoxelGrid, cx: number, cy: number, cz: number, cvals: Float32Array): [number, number, number] | null {
  const { sdf, nx, ny } = g;
  let mask = 0;
  for (let c = 0; c < 8; c += 1) {
    const v = sdf[idx3(cx + CORNERS[c][0], cy + CORNERS[c][1], cz + CORNERS[c][2], nx, ny)];
    cvals[c] = v;
    if (v < 0) {mask |= 1 << c;}
  }
  if (mask === 0 || mask === 255) {return null;}
  let px = 0, py = 0, pz = 0, n = 0;
  for (const [a, b] of EDGES) {
    const va = cvals[a], vb = cvals[b];
    if ((va < 0) === (vb < 0)) {continue;}
    const t = va / (va - vb);
    px += CORNERS[a][0] + (CORNERS[b][0] - CORNERS[a][0]) * t;
    py += CORNERS[a][1] + (CORNERS[b][1] - CORNERS[a][1]) * t;
    pz += CORNERS[a][2] + (CORNERS[b][2] - CORNERS[a][2]) * t;
    n += 1;
  }
  return [px / n, py / n, pz / n];
}

/** Pass 1: one vertex per sign-changing cell, at the mean of the cell's
 *  edge crossings. */
function netVertices(g: VoxelGrid, cellVert: Int32Array, pos: number[]): void {
  const { nx, ny, nz, cell, ox, oy, oz } = g;
  const ncx = nx - 1, ncy = ny - 1, ncz = nz - 1;
  const cvals = new Float32Array(8);
  for (let cz = 0; cz < ncz; cz += 1) {
    for (let cy = 0; cy < ncy; cy += 1) {
      for (let cx = 0; cx < ncx; cx += 1) {
        const cmean = cellCrossing(g, cx, cy, cz, cvals);
        if (!cmean) {continue;}
        pos.push(ox + (cx + cmean[0]) * cell, oy + (cy + cmean[1]) * cell, oz + (cz + cmean[2]) * cell);
        cellVert[idx3(cx, cy, cz, ncx, ncy)] = pos.length / 3 - 1;
      }
    }
  }
}

/** Mesh an SDF lattice with naive surface nets. Boundary-layer quads are
 * dropped (no rim stitch) - fine for a demo volume embedded in terrain. */
export function meshSurfaceNets(g: VoxelGrid): VoxelMeshData {
  const t0 = performance.now();
  const { sdf, nx, ny, nz, cell, ox, oy, oz } = g;
  const ncx = nx - 1, ncy = ny - 1, ncz = nz - 1;
  const cellVert = new Int32Array(ncx * ncy * ncz).fill(-1);
  const pos: number[] = [];

  // pass 1: one vertex per sign-changing cell, at the mean of edge crossings
  netVertices(g, cellVert, pos);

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
    if (cells.some((c) => c < 0)) {return;}
    const [a, b, c, d] = cells;
    ind.push(a, b, c, a, c, d);
  };
  // the 4 cells around the edge: offsets in the plane perpendicular to the axis
  const gatherCells = (x: number, y: number, z: number, axis: 0 | 1 | 2): number[] | null => {
    const cells: number[] = [];
    for (let u = -1; u <= 0; u += 1) {
      for (let v = -1; v <= 0; v += 1) {
        let ccx = x; let ccy = y; let ccz = z;
        if (axis === 0) {ccy += u; ccz += v;}
        else if (axis === 1) {ccx += u; ccz += v;}
        else {ccx += v; ccy += u;}
        if (ccx < 0 || ccy < 0 || ccz < 0 || ccx >= ncx || ccy >= ncy || ccz >= ncz) {return null;} // boundary: drop
        cells.push(cellVert[idx3(ccx, ccy, ccz, ncx, ncy)]);
      }
    }
    return cells;
  };
  const emit = (x: number, y: number, z: number, axis: 0 | 1 | 2): void => {
    const a = sdf[idx3(x, y, z, nx, ny)];
    const b = sdf[idx3(x + (axis === 0 ? 1 : 0), y + (axis === 1 ? 1 : 0), z + (axis === 2 ? 1 : 0), nx, ny)];
    if ((a < 0) === (b < 0)) {return;}
    const cells = gatherCells(x, y, z, axis);
    if (!cells) {return;} // boundary: drop
    // winding: solid at edge start (a<0) faces one way, air at start the other -
    // flip by swapping the two middle verts of the quad ordering.
    if (a < 0) {quad([cells[0], cells[1], cells[3], cells[2]]);}
    else {quad([cells[0], cells[2], cells[3], cells[1]]);}
  };
  for (let z = 0; z < nz; z += 1) {
    for (let y = 0; y < ny; y += 1) {
      for (let x = 0; x < nx; x += 1) {
        if (x < nx - 1) {emit(x, y, z, 0);}
        if (y < ny - 1) {emit(x, y, z, 1);}
        if (z < nz - 1) {emit(x, y, z, 2);}
      }
    }
  }

  // winding fix: a quad whose geometric normal opposes the mean vertex normal
  // gets flipped - watertight-proof regardless of axis-ordering mistakes above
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

/** capsule (segment ab, radius r) signed distance - negative inside */
function capsule(p: readonly [number, number, number], a: readonly [number, number, number], b: readonly [number, number, number], r: number): number {
  const [px, py, pz] = p;
  const [ax, ay, az] = a;
  const [bx, by, bz] = b;
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const len2 = abx * abx + aby * aby + abz * abz || 1e-9;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / len2));
  const dx = apx - abx * t, dy = apy - aby * t, dz = apz - abz * t;
  return Math.hypot(dx, dy, dz) - r;
}

// --- deterministic 3D value noise (seeded, pure - server/client would agree) ---
function hash3(ix: number, iy: number, iz: number, seed: number): number {
  let h = (ix * 374_761_393 + iy * 668_265_263 + iz * 2_246_822_519 + seed * 3_266_489_917) | 0;
  h = Math.imul(h ^ (h >>> 13), 1_274_126_177);
  return ((h ^ (h >>> 16)) >>> 0) / 4_294_967_295;
}
function noise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
  let v = 0;
  for (let dz = 0; dz <= 1; dz += 1) {
    for (let dy = 0; dy <= 1; dy += 1) {
      for (let dx = 0; dx <= 1; dx += 1) {
        const w = (dx ? sx : 1 - sx) * (dy ? sy : 1 - sy) * (dz ? sz : 1 - sz);
        v += w * hash3(ix + dx, iy + dy, iz + dz, seed);
      }
    }
  }
  return v * 2 - 1; // [-1, 1]
}
function fbm3(x: number, y: number, z: number, seed: number): number {
  return noise3(x, y, z, seed) * 0.65 + noise3(x * 2.3, y * 2.3, z * 2.3, seed + 77) * 0.35;
}
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6D_2B_79_F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export interface DemoVoxelOpts {
  field: Heightfield;
  ws: number;
  cell: number;
  seed: number;
  caves: boolean;
  overhangs: boolean;
  pillars: boolean;
  arch: boolean;
}

const CAVE_K = 1 / 38;    // cave noise spatial frequency - wide sparse tunnels
const CAVE_T = 0.1;      // isosurface half-width - tube thickness
const MOD_K = 1 / 42;     // surface-modulation frequency - shelf/overhang scale
const MOD_AMP = 2.4;      // modest: slopes must stay skiable, nothing absurd

function scanHeightRange(field: Heightfield, ws: number): [number, number] {
  let hMin = Infinity, hMax = -Infinity;
  for (let z = -ws / 2; z <= ws / 2; z += 16) {
    for (let x = -ws / 2; x <= ws / 2; x += 16) {
      const h = hmHeight(field, x, z);
      if (h < hMin) {hMin = h;}
      if (h > hMax) {hMax = h;}
    }
  }
  return [hMin, hMax];
}

function scanValley(field: Heightfield, ws: number): [number, number, number] {
  let valX = 0, valZ = 0, valH = Infinity;
  for (let z = -ws / 4; z <= ws / 4; z += 24) {
    for (let x = -ws / 4; x <= ws / 4; x += 24) {
      const h = hmHeight(field, x, z);
      const d = Math.hypot(x, z);
      if (d < 300 && h < valH) { valH = h; valX = x; valZ = z; }
    }
  }
  return [valX, valZ, valH];
}

/** One lattice sample's density: base heightfield distance, plus density
 *  modulation (rock banding + occasional overhangs, fading with distance
 *  from the surface so slopes stay clean and skiable) and isosurface-
 *  intersection caves (stateless + deterministic - tubes where two
 *  independent 3D noises both sit near zero; strength fades toward the
 *  surface: some mouths open, no swiss-cheese map). */
function sampleDensity(wx: number, wy: number, wz: number, d: number, env: { o: DemoVoxelOpts; caveSeed: number; caveSeed2: number; modSeed: number }): number {
  const { o, caveSeed, caveSeed2, modSeed } = env;
  let s = d;
  if (Math.abs(d) >= 14) {return s;}
  if (o.overhangs) {
    const band = Math.exp(-(d * d) / (2 * 9 * 9));
    s += fbm3(wx * MOD_K, wy * MOD_K, wz * MOD_K, modSeed) * MOD_AMP * band;
  }
  if (!o.caves || d >= 2) {return s;}
  const na = noise3(wx * CAVE_K, wy * CAVE_K, wz * CAVE_K, caveSeed);
  const nb = noise3(wx * CAVE_K, wy * CAVE_K, wz * CAVE_K, caveSeed2);
  const q = Math.max(Math.abs(na), Math.abs(nb)) / CAVE_T;
  if (q >= 1) {return s;}
  const depth = Math.max(0, -d);
  const mask = 0.18 + 0.82 * Math.min(1, depth / 18);
  const carve = (1 - q) * 9 * mask;
  if (carve > s) {return carve;} // air wins
  return s;
}

/** Procedural voxel map: heightfield base + noise-driven topology. Tuned for
 * playable Tribes terrain - modest amplitudes, sparse features, clean slopes. */
export function buildDemoGrid(o: DemoVoxelOpts): VoxelGrid {
  const { field, ws, cell } = o;
  // scan terrain height range at lattice stride for the vertical bounds
  const [hMin, hMax] = scanHeightRange(field, ws);
  const headroom = 70; // arches/pillars live above the highest terrain
  const oy = hMin - 12;
  const ny = Math.ceil((hMax + headroom - oy) / cell) + 1;
  const nx = Math.ceil(ws / cell) + 1;
  const nz = nx;
  const ox = -ws / 2, oz = -ws / 2;
  const sdf = new Float32Array(nx * ny * nz);

  // valley scan: arch placement + pillar height cap reference
  const rng = mulberry32(o.seed * 1013 + 7);
  const [valX, valZ, valH] = scanValley(field, ws);

  const lx = (x: number): number => ox + x * cell;
  const ly = (y: number): number => oy + y * cell;
  const lz = (z: number): number => oz + z * cell;
  const denEnv = { o, caveSeed: o.seed * 31 + 5, caveSeed2: o.seed * 57 + 11, modSeed: o.seed * 91 + 3 };
  for (let z = 0; z < nz; z += 1) {
    const wz = lz(z);
    for (let y = 0; y < ny; y += 1) {
      const wy = ly(y);
      for (let x = 0; x < nx; x += 1) {
        const wx = lx(x);
        const h = hmHeight(field, wx, wz);
        const d = wy - h; // negative below surface = solid
        sdf[idx3(x, y, z, nx, ny)] = sampleDensity(wx, wy, wz, d, denEnv);
      }
    }
  }

  // bbox-restricted pass for placed features (arch + pillars)
  const eachInBox = (lo: readonly [number, number, number], hi: readonly [number, number, number], fn: (wx: number, wy: number, wz: number, i: number) => void): void => {
    const [x0, y0, z0] = lo;
    const [x1, y1, z1] = hi;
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

  // one natural arch across the deepest central valley - bent capsule chain
  if (o.arch) {
    const span = 60 + rng() * 30, rise = 26 + rng() * 14;
    const ax = valX + (rng() - 0.5) * 60, az = valZ + (rng() - 0.5) * 60;
    const rot = rng() * Math.PI;
    const cosr = Math.cos(rot), sinr = Math.sin(rot);
    const pts: [number, number, number][] = [];
    for (let t = 0; t <= 1.001; t += 0.08) {
      const a = t * Math.PI;
      const u = -span / 2 + t * span, v = Math.cos(a * 0.7) * 8;
      pts.push([
        ax + u * cosr - v * sinr,
        valH + Math.sin(a) * rise + 2,
        az + u * sinr + v * cosr,
      ]);
    }
    const rArch = 4.5 + rng() * 1.5;
    for (let i = 0; i + 1 < pts.length; i += 1) {
      const [ax2, ay2, az2] = pts[i], [bx, by, bz] = pts[i + 1];
      const p = rArch + cell;
      eachInBox([Math.min(ax2, bx) - p, Math.min(ay2, by) - p, Math.min(az2, bz) - p], [Math.max(ax2, bx) + p, Math.max(ay2, by) + p, Math.max(az2, bz) + p],
        (wx, wy, wz, ii): void => {
          const c = capsule([wx, wy, wz], [ax2, ay2, az2], [bx, by, bz], rArch);
          if (c < sdf[ii]) {sdf[ii] = c;} // union: solid wins
        });
    }
  }

  // a few hoodoo pillars in low open ground - slight lean, bulbous caprock
  // (alien but geologically real: harder cap erodes slower). hills keep clean
  if (o.pillars) {
    const lowH = valH;
    for (let pi = 0; pi < 3; pi += 1) {
      const px = (rng() - 0.5) * ws * 0.6;
      const pz = (rng() - 0.5) * ws * 0.6;
      const base = hmHeight(field, px, pz);
      if (base > lowH + (hMax - lowH) * 0.45) {continue;}
      const height = 30 + rng() * 22;
      const lean = (rng() - 0.5) * 8;
      const rShaft = 6 + rng() * 4;
      const pts: [number, number, number][] = [];
      const segs = 6;
      for (let si = 0; si <= segs; si += 1) {
        const t = si / segs;
        pts.push([px + lean * t * t, base - 4 + height * t, pz + lean * 0.6 * t * t]);
      }
      for (let i = 0; i + 1 < pts.length; i += 1) {
        const t = i / (pts.length - 2);
        const r = rShaft * (1 + (t > 0.75 ? (t - 0.75) * 2.2 : 0)); // caprock bulb
        const [ax2, ay2, az2] = pts[i], [bx, by, bz] = pts[i + 1];
        const p = r + cell;
        eachInBox([Math.min(ax2, bx) - p, Math.min(ay2, by) - p, Math.min(az2, bz) - p], [Math.max(ax2, bx) + p, Math.max(ay2, by) + p, Math.max(az2, bz) + p],
          (wx, wy, wz, ii): void => {
            const c = capsule([wx, wy, wz], [ax2, ay2, az2], [bx, by, bz], r);
            if (c < sdf[ii]) {sdf[ii] = c;}
          });
      }
    }
  }
  return { sdf, nx, ny, nz, cell, ox, oy, oz, features: { hill: [0, hMax, 0], valley: [valX, valH, valZ] } };
}
