import * as THREE from 'three';
import type { Heightfield } from '../../../shared/heightfield.js';

import {
  TERRAIN_HEIGHT_SCALE, TERRAIN_WORLD_SCALE, TERRAIN_HEIGHTMAP_DIVISOR, TERRAIN_STRUCTURE_LIPS
} from '../core/config.js';
import { urlParams } from '../core/params.js';
import { nodeErrMeasured, scanNodeErrors } from './hmErrScan.js';

const HSCALE = TERRAIN_HEIGHT_SCALE;
const DEFAULT_WORLD_SCALE = TERRAIN_WORLD_SCALE;

// Step size for CPU-side normal calculation (matches finest clipmap spacing)
const CPU_STEP = 5;

let hmData: Uint8ClampedArray | null = null;
let hmSize = 0;
// Per-map vertical gain (spec.heightScale) - multiplies HSCALE in every
// world-height read AND the shader uniforms, so physics, prediction and
// the mesh scale together. Server's field carries the same multiplier.
let hmScale = 1;
// Per-map tile span (spec.tileSize) - meters one heightmap wrap covers.
// T2 ports run 2048m tiles; default stays the engine's 1500.
let hmWorldScale = DEFAULT_WORLD_SCALE;

// Coarse per-cell max over the heightmap - lets a swept segment reject
// terrain in one lookup when it flies entirely above the local ground.
// 64×64 cells covers the world; a cell's max can never under-report, so
// skipping on `minY > cellMax` can't hide a real hit.
const MAXGRID = 64;
const maxGrid = new Uint8Array(MAXGRID * MAXGRID);

function cellMax(cx: number, cz: number, texel: number): number {
  let m = 0;
  const xEnd = Math.min(hmSize, (cx + 1) * texel);
  const zEnd = Math.min(hmSize, (cz + 1) * texel);
  for (let z = cz * texel; z < zEnd; z += 1) {
    const row = (z * hmSize + cx * texel) * 4;
    for (let x = cx * texel; x < xEnd; x += 1) {
      const v = hmData![row + (x - cx * texel) * 4];
      if (v > m) {m = v;}
    }
  }
  return m;
}

function buildMaxGrid(): void {
  maxGrid.fill(0);
  if (!hmData || !hmSize) {return;}
  const texel = Math.max(1, Math.floor(hmSize / MAXGRID));
  for (let cz = 0; cz < MAXGRID; cz += 1) {
    for (let cx = 0; cx < MAXGRID; cx += 1) {
      maxGrid[cz * MAXGRID + cx] = cellMax(cx, cz, texel);
    }
  }
}

/** Scaled world height of the tallest texel anywhere under the XZ rect
 *  (world coords, wrapped like sampleHeight). Returns 0 before data loads -
 *  callers must treat 0 as "unknown", not "flat". */
const toCell = (w: number): number => {
  const u = (((w / hmWorldScale) % 1) + 1) % 1;
  return Math.min(MAXGRID - 1, Math.floor(u * MAXGRID));
};
const span = (a: number, b: number): number => {
  const d = (b - a + MAXGRID) % MAXGRID;
  return Math.min(d, MAXGRID - 1) + 1;
};

export function maxHeightInRect(wx0: number, wz0: number, wx1: number, wz1: number): number {
  if (!hmData || !hmSize) {return 0;}
  // Walk cells from each end mod MAXGRID - a seam-crossing rect covers
  // its real cells; a rect spanning the world just scans the row (a
  // superset still can't under-report the max).
  const xa = toCell(wx0), xb = toCell(wx1);
  const za = toCell(wz0), zb = toCell(wz1);
  const nx = span(xa, xb), nz = span(za, zb);
  let m = 0;
  for (let iz = 0; iz < nz; iz += 1) {
    const z = (za + iz) % MAXGRID;
    const row = z * MAXGRID;
    for (let ix = 0; ix < nx; ix += 1) {
      const v = maxGrid[row + (xa + ix) % MAXGRID];
      if (v > m) {m = v;}
    }
  }
  return (m / TERRAIN_HEIGHTMAP_DIVISOR) * HSCALE * hmScale;
}

/** Server-format heightmap: 8-byte LE header (w,h) + uint8 grid, stride 1.
 *  This is what maps/<name>.bin carries - same bytes the server's
 *  BallSim/RoomMoveSim parse, so client prediction and server truth sample
 *  the identical field. */
export function setHeightScale(mult: number): void {
  if (mult === hmScale) {return;}
  hmScale = mult;
  _hvc.clear(); // visual cache holds scaled world heights - stale otherwise
  invalidateField();
}

export function getHeightScale(): number {
  return hmScale;
}

export function setWorldScale(meters: number): void {
  if (meters === hmWorldScale) {return;}
  hmWorldScale = meters;
  _hvc.clear();
  invalidateField();
}

export function getWorldScale(): number {
  return hmWorldScale;
}

/** Push the resident field's gain/span into the render uniforms - call
 *  wherever the module state is set outside applyTerrain (boot prime,
 *  demo inject/restore) or the mesh draws at the old gain while the
 *  collider already samples the new one. */
export function applyHeightfieldScale(terrain: { setHeightScale(v: number): void; setWorldScale(v: number): void }): void {
  terrain.setHeightScale(HSCALE * hmScale);
  terrain.setWorldScale(hmWorldScale);
}

export async function loadHeightfieldBin(url: string): Promise<void> {
  const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const w = view.getUint32(0, true);
  const h = view.getUint32(4, true);
  if (w !== h || w < 2 || buf.byteLength !== 8 + w * h) {
    throw new Error(`Bad heightfield bin: ${w}x${h}, ${buf.byteLength} bytes (${url})`);
  }
  const src = buf.subarray(8);
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    rgba[i * 4] = src[i]!;
    rgba[i * 4 + 1] = src[i]!;
    rgba[i * 4 + 2] = src[i]!;
    rgba[i * 4 + 3] = 255;
  }
  hmData = rgba;
  hmSize = w;
  buildMaxGrid();
  rebuildVisual(); // lips reapply on the new field - sources persist across swaps
  invalidateField();
}

function hmSample(x: number, z: number): number {
  const idx = (z * hmSize + x) * 4;
  return hmData![idx] / TERRAIN_HEIGHTMAP_DIVISOR; // R channel 0..1
}

// Raw bilinear read - the FIELD, not the collider. Ground truth is the
// 5m L0 chord in sampleHeight (see shared/heightfield.ts hmHeight -
// physics on both ends now collides with the drawn clipmap surface).
function sampleHeightmap(wx: number, wz: number): number {
  // GPU texture2D + LinearFilter evaluates at texel CENTERS - texel i sits at
  // (i + 0.5)/N in UV space. Sample identically on CPU (u shifted by -0.5) or
  // physics height is offset half a texel from the rendered mesh, which puts
  // the player/projectiles inside hills on steep slopes.
  const u = (((wx / hmWorldScale) % 1) + 1) % 1 * hmSize - 0.5;
  const v = (((wz / hmWorldScale) % 1) + 1) % 1 * hmSize - 0.5;
  const x0 = ((Math.floor(u) % hmSize) + hmSize) % hmSize;
  const z0 = ((Math.floor(v) % hmSize) + hmSize) % hmSize;
  const x1 = (x0 + 1) % hmSize;
  const z1 = (z0 + 1) % hmSize;
  const fx = u - Math.floor(u);
  const fz = v - Math.floor(v);
  const h =
    hmSample(x0, z0) * (1 - fx) * (1 - fz) +
    hmSample(x1, z0) * fx * (1 - fz) +
    hmSample(x0, z1) * (1 - fx) * fz +
    hmSample(x1, z1) * fx * fz;
  return h * HSCALE * hmScale;
}

// Lattice-corner memo: the 5m chord corners are EXACT discrete samples -
// h(x0,z0) at a lattice point is a pure function of that point, so caching
// it is not the quantization mistake warned about below (which would key
// on the query cell and return a neighbor's height). Entities resample the
// same handful of corners every frame - players, remotes, bots and shells
// share cells - and sampleHeightmap was 1.9% of all main-thread samples in
// the brawl CPU profile (_tools/e2e/_cpuprof.ts). Invalidate on any field
// swap via invalidateField().
const _cornerCache = new Map<number, number>();
function latticeHeight(x: number, z: number): number {
  const k = x * 131_072 + z;
  let v = _cornerCache.get(k);
  if (v === undefined) {
    v = sampleHeightmap(x, z);
    _cornerCache.set(k, v);
  }
  return v;
}

// No quantization memo on the QUERY position here - a cell-keyed cache
// returns a neighbor's height (up to ~slope×cell error), and this feeds
// prediction ground clamps: a wrong clamp reads as sim divergence →
// corrections. Corner reads are exact, the interpolation stays per-query.
export function sampleHeight(wx: number, wz: number): number {
  if (!hmData) {return 0;}
  // The L0 clipmap chord (two flat triangles per 5m cell, world-anchored
  // lattice) - mirrors shared/heightfield.ts hmChord so prediction lands
  // on the same surface the server sims AND the GPU draws.
  const s = 5;
  const x0 = Math.floor(wx / s) * s, z0 = Math.floor(wz / s) * s;
  const h00 = latticeHeight(x0, z0), h10 = latticeHeight(x0 + s, z0);
  const h01 = latticeHeight(x0, z0 + s), h11 = latticeHeight(x0 + s, z0 + s);
  const tx = (wx - x0) / s, tz = (wz - z0) / s;
  return tx + tz <= 1
    ? h00 + (h10 - h00) * tx + (h01 - h00) * tz
    : h11 + (h10 - h11) * (1 - tz) + (h01 - h11) * (1 - tx);
}

// Visual-only cached read: debris shards / ambient particles ask for the
// same few 1m cells every frame while skimming ground. ~slope×1m error is
// invisible for decoration; sim code must keep calling sampleHeight above.
const _hvc = new Map<number, number>();
export function sampleHeightVisual(wx: number, wz: number): number {
  const k = (Math.trunc(wx)) * 131_072 + (Math.trunc(wz));
  let v = _hvc.get(k);
  if (v === undefined) {
    if (_hvc.size > 2048) {_hvc.clear();}
    v = sampleHeight(wx, wz);
    _hvc.set(k, v);
  }
  return v;
}

/** Raw RGBA pixels for the GPU displacement texture - Terrain uploads this
 *  verbatim; null until the field arrives via injectHeightmapBytes. When
 *  structure sediment lips are set, this returns the BUMPED visual copy -
 *  the sim still reads raw hmData everywhere else (the lip is cosmetic:
 *  a couple of meters under a structure's own footprint, below anything
 *  gameplay would sample honestly). */
export function getHeightmapData(): { data: Uint8ClampedArray; size: number } | null {
  const d = hmVisual ?? hmData;
  if (d) {packLodMin(d);}
  return d ? { data: d, size: hmSize } : null;
}

// --- LOD min channels ------------------------------------------------------
// Coarse clipmap rings draw chords over up-to-40m cells; the chord interior
// can hang above the sim surface and swallow remotes/pickups (the "buried
// under terrain" class). G/B/A carry a min-pool of R at each coarse level's
// reach (10/40/80m - the real vertSpacing chords, not the nominal cell);
// a level's vertex samples its own channel, so the drawn triangle is never
// above the collider anywhere in its cell. Residual flips to "slightly
// above a coarsened dip" - shootable-honest. C6 in
// _docs/UPHEAVAL/CANDIDATES.md. Only R feeds the min (lips included).
// ?terrainlod=cdlod switches terrain to error-driven node LOD (CDLOD):
// node vert spacings are x2 (5/10/20/40) instead of the ring chord
// reaches (10/40/80), so the min-pool channels repack to match. Boot-time
// flag only - the pack happens once per heightmap arrival.
const CDLOD_ON = urlParams.get('terrainlod') !== 'ring'; // default since the artifact fix batch; ?terrainlod=ring keeps the old clipmap as fallback
const LOD_SPACINGS_M = CDLOD_ON ? [0, 10, 20, 40] : [0, 10, 40, 80]; // channel = level; 0 = exact R
let hmPackedSrc: Uint8ClampedArray | null = null;
let hmByteLo = 0;
let hmByteHi = 255;

/** Vertical extent [min,max] in meters of the packed heightfield (exact
 *  bytes, pre-bump). CDLOD's frustum cull box sizes itself from this. */
export function heightRangeM(): [number, number] {
  const k = HSCALE * hmScale / TERRAIN_HEIGHTMAP_DIVISOR;
  return [hmByteLo * k, hmByteHi * k];
}

// --- CDLOD node error bounds ----------------------------------------------
// Per-node geometric error for the error-driven LOD selector: half the
// (max-min) byte range of the field over the node's footprint - the bound
// on how far a level-L node chord can deviate from the field. Stored in
// BYTES (converted to meters at query via the same scale as sampleChannel)
// because hmScale is set per map after the pack.
export const CDLOD_SPACINGS_M = [5, 10, 20, 40];
export const CDLOD_NODE_DIVS = 32; // cells per node side; extent = 32*spacing
const lodNodeErr: Uint8Array[] = [];
const lodNodeCols = [0, 0, 0, 0];
const lodNodeTexels = [0, 0, 0, 0];

function packLodNodeErr(src: Uint8ClampedArray, N: number): void {
  const texel = hmWorldScale / N;
  // Allocate the tables synchronously - queries read zero error (no
  // refinement) until the scan lands, which renders briefly coarse but
  // never wrong. The scan itself is ~250ms of pure arithmetic at N=513:
  // brutal as a join-path block, so it runs in a worker off-thread and
  // the results pour into these arrays when they arrive. Structure-bump
  // repairs apply AFTER the pour (the worker scanned pre-bump bytes).
  for (let lod = 0; lod < CDLOD_SPACINGS_M.length; lod += 1) {
    const spacing = CDLOD_SPACINGS_M[lod]!;
    const extent = spacing * CDLOD_NODE_DIVS;
    const nt = Math.max(1, Math.round(extent / texel));
    const cols = Math.ceil(N / nt);
    lodNodeErr[lod] = new Uint8Array(cols * cols);
    lodNodeCols[lod] = cols;
    lodNodeTexels[lod] = nt;
  }
  errScanPending = true;
  const applySync = (): void => {
    const r = scanNodeErrors(src, N, hmWorldScale, [...CDLOD_SPACINGS_M], CDLOD_NODE_DIVS);
    for (let lod = 0; lod < r.errs.length; lod += 1) {
      lodNodeErr[lod]!.set(r.errs[lod]!);
    }
    errScanPending = false;
  };
  if (typeof Worker === 'undefined') {applySync(); return;}
  try {
    errScanWorker?.terminate();
    const scanT0 = performance.now();
    const w = new Worker(new URL('./hmErrWorker.ts', import.meta.url), { type: 'module' });
    errScanWorker = w;
    const scanSrc = src.slice(); // worker gets its own copy - the live field keeps mutating under bumps
    w.addEventListener('message', (e: MessageEvent): void => {
      if (errScanWorker !== w) {return;} // superseded by a newer map's scan
      // The scan arrived already-computed - pouring it into the tables
      // is a few KB of copies, nothing like the scan itself.
      const r = e.data as { errs: Uint8Array[] };
      for (let lod = 0; lod < r.errs.length; lod += 1) {
        if (lodNodeErr[lod] && r.errs[lod]) {lodNodeErr[lod]!.set(r.errs[lod]!);}
      }
      errScanPending = false;
      // oxlint-disable-next-line no-console -- verification channel for the offload; harmless noise floor one-per-map
      console.info(`[heightmap] node-err scan poured off-thread (${((performance.now() - scanT0)).toFixed(0)}ms wall)`);
      // Bump repairs on the live field postdate the scanned bytes -
      // restamp the dirty rect over the poured tables.
      if (bumpDirtyX1 >= bumpDirtyX0) {repackNodeErrRect(src, N);}
      w.terminate();
      if (errScanWorker === w) {errScanWorker = null;}
    });
    w.addEventListener('error', (): void => { if (errScanPending) {applySync();} });
    // oxlint-disable-next-line require-post-message-target-origin -- Worker.postMessage takes transfer/options, not a targetOrigin
    w.postMessage({ src: scanSrc, N, ws: hmWorldScale, spacings: [...CDLOD_SPACINGS_M], divs: CDLOD_NODE_DIVS });
  } catch {
    applySync();
  }
}
let errScanPending = false;
let errScanWorker: Worker | null = null;

// Incremental repack state: the full measured-error scan costs ~246ms at
// N=513 (vitest zzPackCost measurement), fine once per map but brutal on
// every structure-bump rebuild (map load chains several). Bumps only
// restamp a handful of texels, so rebuildVisual accumulates the dirty
// texel rect and the repack recomputes just the overlapping nodes.
let errPackedForData: Uint8ClampedArray | null = null;
let bumpDirtyX0 = Infinity, bumpDirtyZ0 = Infinity, bumpDirtyX1 = -Infinity, bumpDirtyZ1 = -Infinity;

function repackNodeErrRect(src: Uint8ClampedArray, N: number): void {
  const pad = 2; // bilinear bleed past probe sites
  for (let lod = 1; lod < CDLOD_SPACINGS_M.length; lod += 1) {
    const s = CDLOD_SPACINGS_M[lod]!;
    const extent = s * CDLOD_NODE_DIVS;
    const cols = lodNodeCols[lod]!;
    const nt = lodNodeTexels[lod]!;
    const arr = lodNodeErr[lod];
    if (!cols || !arr) {continue;}
    const nx0 = Math.max(0, Math.floor((bumpDirtyX0 - pad) / nt));
    const nx1 = Math.min(cols - 1, Math.floor((bumpDirtyX1 + pad) / nt));
    const nz0 = Math.max(0, Math.floor((bumpDirtyZ0 - pad) / nt));
    const nz1 = Math.min(cols - 1, Math.floor((bumpDirtyZ1 + pad) / nt));
    for (let nz = nz0; nz <= nz1; nz += 1) {
      for (let nx = nx0; nx <= nx1; nx += 1) {
        arr[nz * cols + nx] = nodeErrMeasured(src, N, hmWorldScale, CDLOD_NODE_DIVS, nx, nz, extent, s);
      }
    }
  }
}

/** Error bound (meters) of a level-L CDLOD node containing world point
 *  (wx,wz). Node lattice min-corners sit at -hmWorldScale/2 + k*extent so
 *  they align with heightmap texels; the bound wraps with the field. */
export function cdlodNodeError(lod: number, wx: number, wz: number): number {
  const d = hmVisual ?? hmData;
  if (!d) {return 0;}
  // Pack BEFORE reading cols - the early-out ordering here meant the
  // first-ever query silently returned 0 and the error tables only
  // existed if sampleHeightLod happened to run first.
  packLodMin(d);
  const cols = lodNodeCols[lod];
  if (!cols) {return 0;}
  const nt = lodNodeTexels[lod]!;
  const u = (((wx / hmWorldScale) % 1 + 1) % 1) * hmSize;
  const v = (((wz / hmWorldScale) % 1 + 1) % 1) * hmSize;
  const nx = Math.min(cols - 1, Math.floor(u / nt));
  const nz = Math.min(cols - 1, Math.floor(v / nt));
  return lodNodeErr[lod]![nz * cols + nx]! / TERRAIN_HEIGHTMAP_DIVISOR * HSCALE * hmScale;
}

function packLodMin(src: Uint8ClampedArray): void {
  if (hmPackedSrc === src || !hmSize) {return;}
  const N = hmSize;
  const texel = hmWorldScale / N;
  if (CDLOD_ON) {
    // CDLOD samples the EXACT field at every level. G/B already start as
    // copies of R from the initial pack, but A starts at 255 - and level 3
    // reads channel A, so without this copy every level-3 node renders at
    // maximum height (the giant triangles shooting across the sky in
    // wireframe view).
    let lo = 255, hi = 0;
    for (let i = 0; i < N * N; i += 1) {
      const v = src[i * 4]!;
      src[i * 4 + 3] = v;
      if (v < lo) {lo = v;}
      if (v > hi) {hi = v;}
    }
    // True vertical extent of the drawn field - the CDLOD frustum cull
    // box uses it instead of a hardcoded +-1000 that silently lies the
    // day a map's heightScale grows past it. Skirt drop and bump lips
    // get a margin at the read site.
    hmByteLo = lo;
    hmByteHi = hi;
    // The windowed minimum was a lower
    // bound meters below truth in rough terrain, and refinement visibly
    // RAISED the surface by that bias - the mushroom growth. Exact vertices
    // trade it for small symmetric chord-interpolation error: coarse chords
    // can sit slightly above the collider inside rough cells, but only at
    // 200m+ where decimeters are unobservable (near field is level 0, which
    // IS the collider chord). Ring clipmap keeps the conservative minpool
    // until cdlod proves itself - its chords reach 40-80m where the
    // violation would be bigger and it has no error-driven refinement to
    // correct rough regions.
  } else {
    const tmp = new Uint8Array(N * N);
    for (let lod = 1; lod < LOD_SPACINGS_M.length; lod += 1) {
      // Texel radius covering every texel that can influence a 5m-lattice
      // point inside a vertex's +-s window (vertex bilinear touches texels
      // +-T of it, each lattice point touches +-T of itself): s+2T.
      const r = Math.ceil((LOD_SPACINGS_M[lod]! + 2 * texel) / texel);
      poolMinHorizontalRGBA(src, 0, tmp, r);
      poolMinVerticalFlat(tmp, src, lod, r);
    }
  }
  if (CDLOD_ON) {
    if (errPackedForData !== hmData) {
      // New field (map load/swap): full measured scan, once per heightmap.
      packLodNodeErr(src, N);
      errPackedForData = hmData;
      bumpDirtyX0 = Infinity; bumpDirtyZ0 = Infinity;
      bumpDirtyX1 = -Infinity; bumpDirtyZ1 = -Infinity;
    } else if (bumpDirtyX1 >= bumpDirtyX0) {
      // Same field, bump restamp: only the overlapping nodes changed.
      // The rect is NOT cleared after use - rebuildVisual restamps every
      // source on each rebuild, so the union rect stays the correct
      // description of what differs from the base field, including the
      // bumps-cleared-entirely path (hmVisual=null falls back to hmData).
      repackNodeErrRect(src, N);
    }
  }
  hmPackedSrc = src;
}

type PoolBuf = Uint8ClampedArray | Uint8Array;

// Horizontal reads the RGBA source lane; vertical reads the flat
// intermediate (the asymmetry the two exported half-pass names encode).
function gatherPoolLine(inp: PoolBuf, inChan: number, line: Uint8Array, N: number, o: number, horiz: boolean): void {
  for (let k = 0; k < N; k += 1) {
    line[k] = horiz ? (inp[(o * N + k) * 4 + inChan] as number) : (inp[k * N + o] as number);
  }
}

function poolLineMin(line: Uint8Array, pooled: Uint8Array, ext: Uint8Array, dq: Int32Array, r: number, N: number): void {
  const win = 2 * r + 1;
  if (win >= N) {
    let m = 255;
    for (let k = 0; k < N; k += 1) { if (line[k]! < m) { m = line[k]!; } }
    pooled.fill(m);
    return;
  }
  for (let i = 0; i < N + 2 * r; i += 1) { ext[i] = line[((i - r) % N + N) % N]!; }
  let head = 0, tail = 0;
  for (let i = 0; i < ext.length; i += 1) {
    while (tail > head && ext[dq[tail - 1]!]! >= ext[i]!) { tail -= 1; }
    dq[tail] = i;
    tail += 1;
    while (dq[head]! <= i - win) { head += 1; }
    const k = i - 2 * r;
    if (k >= 0) { pooled[k] = ext[dq[head]!]!; }
  }
}

function scatterPoolLine(out: PoolBuf, outChan: number, pooled: Uint8Array, N: number, o: number, horiz: boolean): void {
  for (let k = 0; k < N; k += 1) {
    if (horiz) { out[o * N + k] = pooled[k]!; } else { out[(k * N + o) * 4 + outChan] = pooled[k]!; }
  }
}

interface PoolAxisArgs {
  inp: PoolBuf;
  inChan: number;
  out: PoolBuf;
  outChan: number;
  r: number;
  horiz: boolean;
  n?: number;
}

function poolMinAxisImpl(args: PoolAxisArgs): void {
  const N = args.n ?? hmSize;
  if (N <= 0) {return;}
  const line = new Uint8Array(N);
  const pooled = new Uint8Array(N);
  const ext = new Uint8Array(N + 2 * args.r);
  const dq = new Int32Array(N + 2 * args.r);
  for (let o = 0; o < N; o += 1) {
    gatherPoolLine(args.inp, args.inChan, line, N, o, args.horiz);
    poolLineMin(line, pooled, ext, dq, args.r, N);
    scatterPoolLine(args.out, args.outChan, pooled, N, o, args.horiz);
  }
}

/** Horizontal half of the separable min-pool: RGBA `inChan` texels into
 *  the flat one-byte intermediate. */
export function poolMinHorizontalRGBA(inp: PoolBuf, inChan: number, out: PoolBuf, r: number, n = hmSize): void {
  poolMinAxisImpl({ inp, inChan, out, outChan: 0, r, horiz: true, n });
}

/** Vertical half: flat intermediate back into the `outChan` RGBA lane.
 *  Sliding-window minimum via a monotonic deque: O(N) per line instead of
 *  O(N*r), bit-identical to the naive scan. The field wraps. */
export function poolMinVerticalFlat(inp: PoolBuf, out: PoolBuf, outChan: number, r: number, n = hmSize): void {
  poolMinAxisImpl({ inp, inChan: 0, out, outChan, r, horiz: false, n });
}

/** Min-pooled field read for clipmap level `lod` (1..3). Same texel-center
 *  bilinear as sampleHeightmap so the CPU mirror equals the GPU vertex. */
export function sampleHeightLod(lod: number, wx: number, wz: number): number {
  const d = hmVisual ?? hmData;
  if (!d || !hmSize) {return 0;}
  packLodMin(d);
  return sampleChannel(d, lod, wx, wz);
}

function sampleChannel(d: Uint8ClampedArray, chan: number, wx: number, wz: number): number {
  const u = (((wx / hmWorldScale) % 1) + 1) % 1 * hmSize - 0.5;
  const v = (((wz / hmWorldScale) % 1) + 1) % 1 * hmSize - 0.5;
  const x0 = ((Math.floor(u) % hmSize) + hmSize) % hmSize;
  const z0 = ((Math.floor(v) % hmSize) + hmSize) % hmSize;
  const x1 = (x0 + 1) % hmSize;
  const z1 = (z0 + 1) % hmSize;
  const fx = u - Math.floor(u);
  const fz = v - Math.floor(v);
  const at = (x: number, z: number): number => d[(z * hmSize + x) * 4 + chan]! / TERRAIN_HEIGHTMAP_DIVISOR;
  const h =
    at(x0, z0) * (1 - fx) * (1 - fz) +
    at(x1, z0) * fx * (1 - fz) +
    at(x0, z1) * (1 - fx) * fz +
    at(x1, z1) * fx * fz;
  return h * HSCALE * hmScale;
}

// --- visual-only sediment lips -------------------------------------------
// Structure bases mound the DRAWN field - organic accumulation around the
// footprint edge so hulls sit IN the ground instead of on it. Bumps merge
// per source ('structs', 'interiors') so each replacer clears its own set
// on map swap; reloadHeightmap re-uploads the texture afterwards.
export interface TerrainBump { x: number; z: number; r: number; h: number }
let hmVisual: Uint8ClampedArray | null = null;
const bumpSources = new Map<string, TerrainBump[]>();

export function setTerrainBumps(source: string, list: TerrainBump[] | null): void {
  if (list?.length) {bumpSources.set(source, list);}
  else {bumpSources.delete(source);}
  rebuildVisual();
}

/** Wipe every bump source - full teardown (tests, demo-inject swaps whose
 *  placement set never re-fires). Structure lists re-push their own lips
 *  on the next apply path; this is the escape hatch when they won't. */
export function clearTerrainBumps(): void {
  bumpSources.clear();
  hmVisual = null;
}

/** One texel of a base apron ring. Angular wobble - the ring radius
 *  breathes by direction so the lip reads wind-drifted, not a stamped
 *  circle. Apron profile: flat under the footprint (<0.35r), peak ~0.9r,
 *  fade to zero at 2r - soil piled at the wall, not under it. */
function stampApronTexel(v: Uint8ClampedArray, dx: number, dz: number, env: { gx: number; gz: number;
  gr: number; seed: number; h: number; metersToByte: number; size: number }): void {
  const { gx, gz, gr, seed, h, metersToByte, size } = env;
  const d = Math.hypot(dx, dz);
  const ang = Math.atan2(dz, dx);
  const tw = d / (gr * (1 + 0.2 * Math.sin(3 * ang + seed) + 0.1 * Math.sin(7 * ang + seed * 1.7)));
  let amp: number;
  if (tw > 0.35 && tw <= 0.9) { const t = (tw - 0.35) / 0.55; amp = t * t * (3 - 2 * t); }
  else if (tw > 0.9 && tw < 2) { const t = 1 - (tw - 0.9) / 1.1; amp = t * t * (3 - 2 * t); }
  else {return;}
  const lift = amp * h * metersToByte;
  if (lift < 1) {return;}
  const x = ((Math.round(gx + dx) % size) + size) % size;
  const z = ((Math.round(gz + dz) % size) + size) % size;
  const p = (z * size + x) * 4;
  const nv = Math.min(255, v[p]! + lift);
  v[p] = nv;
  v[p + 1] = nv;
  v[p + 2] = nv;
}

// Dirty-rect accumulation for the incremental error-table repack.
// The stamp wraps toroidally; a bump straddling the seam would need
// two rects, so it conservatively dirties the whole axis instead -
// still vastly cheaper than the full scan.
function noteDirtyTexels(gx: number, gz: number, reach: number): void {
  const x0 = gx - reach - 1, x1 = gx + reach + 1;
  const z0 = gz - reach - 1, z1 = gz + reach + 1;
  bumpDirtyX0 = Math.min(bumpDirtyX0, x0 < 0 || x1 >= hmSize ? 0 : x0);
  bumpDirtyX1 = Math.max(bumpDirtyX1, x0 < 0 || x1 >= hmSize ? hmSize - 1 : x1);
  bumpDirtyZ0 = Math.min(bumpDirtyZ0, z0 < 0 || z1 >= hmSize ? 0 : z0);
  bumpDirtyZ1 = Math.max(bumpDirtyZ1, z0 < 0 || z1 >= hmSize ? hmSize - 1 : z1);
}

function rebuildVisual(): void {
  if (!TERRAIN_STRUCTURE_LIPS || urlParams.noLips || !hmData || !hmSize || bumpSources.size === 0) {hmVisual = null; return;}
  const v = new Uint8ClampedArray(hmData);
  const metersToByte = TERRAIN_HEIGHTMAP_DIVISOR / (HSCALE * hmScale);
  let idx = 0;
  for (const list of bumpSources.values()) {
    for (const b of list) {
      const seed = idx * 2.17; idx += 1;
      const gx = (((b.x / hmWorldScale) % 1 + 1) % 1) * hmSize;
      const gz = (((b.z / hmWorldScale) % 1 + 1) % 1) * hmSize;
      const gr = (b.r / hmWorldScale) * hmSize;
      const reach = Math.ceil(gr * 2.1);
      noteDirtyTexels(gx, gz, reach);
      for (let dz = -reach; dz <= reach; dz += 1) {
        for (let dx = -reach; dx <= reach; dx += 1) {
          stampApronTexel(v, dx, dz, { gx, gz, gr, seed, h: b.h, metersToByte, size: hmSize });
        }
      }
    }
  }
  hmVisual = v;
}

/** The heightmap in the shared format - server-owned creatures (ballSim)
 *  replay flight against the identical field, so prediction lands on the
 *  same vertices as the server's sim. */
let _fieldObj: Heightfield | null = null;
export function getHeightfield(): Heightfield | null {
  // Cached wrapper - heightfield.chordTaps keys its chord-tap cache on the
  // field OBJECT; minting a fresh wrapper here invalidated the cache every
  // call and rebuilt the span² tap array inside every stepBall (~9ms×N).
  if (!hmData) { _fieldObj = null; return null; }
  if (!_fieldObj) {_fieldObj = { size: hmSize, data: hmData, stride: 4, heightScale: hmScale, worldScale: hmWorldScale };}
  return _fieldObj;
}
/** Any module-state mutation must rebuild the cached field wrapper or
 *  stale size/scale leaks into physics sampling. */
function invalidateField(): void {
  _fieldObj = null;
  _cornerCache.clear();
  _hvc.clear(); // visual cache keyed on world cells - stale heights otherwise survive a map swap
}

// Full module state, restorable - demo playback swaps in the clip's
// embedded terrain, then hands the live map back on stop.
export interface HeightmapSnapshot {
  data: Uint8ClampedArray | null; size: number; scale: number; worldScale: number;
}

export function snapshotHeightmap(): HeightmapSnapshot {
  return { data: hmData, size: hmSize, scale: hmScale, worldScale: hmWorldScale };
}

export function restoreHeightmap(snap: HeightmapSnapshot): void {
  hmData = snap.data; hmSize = snap.size; hmScale = snap.scale; hmWorldScale = snap.worldScale;
  buildMaxGrid();
  rebuildVisual();
  _hvc.clear();
  invalidateField();
}



/** Replace the field with a stride-1 u8 grid (e.g. a demo's embedded
 *  HMAP). Returns a restore() that hands back the previous field -
 *  callers must also Terrain.reloadHeightmap() on both transitions. */
export function injectHeightmapBytes(
  data: Uint8Array | Uint8ClampedArray, size: number, heightScale: number, worldScale: number
): () => void {
  const prev = snapshotHeightmap();
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    rgba[i * 4] = data[i]!;
    rgba[i * 4 + 1] = data[i]!;
    rgba[i * 4 + 2] = data[i]!;
    rgba[i * 4 + 3] = 255;
  }
  hmData = rgba; hmSize = size; hmScale = heightScale; hmWorldScale = worldScale;
  buildMaxGrid();
  rebuildVisual();
  _hvc.clear();
  invalidateField();
  return (): void => restoreHeightmap(prev);
}

const _normalTmp = new THREE.Vector3();

export function sampleNormal(wx: number, wz: number): THREE.Vector3 {
  const e = CPU_STEP * 0.5;
  const hL = sampleHeight(wx - e, wz);
  const hR = sampleHeight(wx + e, wz);
  const hD = sampleHeight(wx, wz - e);
  const hU = sampleHeight(wx, wz + e);
  const n = _normalTmp.set(hL - hR, 2 * e, hD - hU).normalize();
  // NaN heights normalize to a NaN vector - feeding it to a quaternion
  // renders the mesh invisible; flat ground is the honest fallback.
  return Number.isFinite(n.x) && Number.isFinite(n.z) ? n : n.set(0, 1, 0);
}
