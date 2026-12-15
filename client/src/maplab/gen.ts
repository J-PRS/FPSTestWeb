// maplab field synth - browser port of _tools/mapbake/genmap.js. Same
// periodic lattice + fBm/ridged/warp/features so generated fields are
// tileable by construction (the clipmap RepeatWrapping never seams).
// Adds what genmap doesn't have: droplet hydraulic erosion + thermal
// talus - the carving pass that turns noise into drainage valleys.
export interface GenParams {
  size: number;        // grid N (field is N×N, world wraps)
  seed: number;
  freq: number;        // octave ladder scale (1 = genmap's 4,9,20,44)
  detail: number;      // high-octave amplitude scale
  noiseType: number;   // 0=fBm, 1=billow, 2=swiss, 3=jordan
  warp: number;
  curl: number;        // 0 = offset warp, 1 = curl-of-potential (no fold-back)
  ridge: number;       // 0 = fBm, 1 = ridged multifractal
  elong: number;       // dune ridges along z
  tilt: number; tiltAxis: 'x' | 'z';
  // Seeded fault scarp: the field offsets across a line through center.
  fault: number;       // signed offset share (-1..1 of the field's range)
  faultAngle: number;  // degrees
  // Glacial-lite: polish parabolic U-troughs along the D8 spine - the
  // ski-line generator. 0 = off.
  glacier: number;
  smoothIters: number; // diffusion creep - laplacian softening passes
  // Base pads - genmap's --flats: N seeded spots level to their own
  // center inside padR meters, AFTER all carving, so stands sit flat.
  flats: number; padR: number;
  bowlR: number; bowlDepth: number;      // center-anchored crater (m)
  plateauR: number; plateauLift: number;
  seaR: number; seaDepth: number;
  vscale: number;
  // erosion (0 droplets = off)
  droplets: number; inertia: number; erodeRate: number;
  depositRate: number; evap: number; capacity: number;
  // Stream-power incision (D8 drainage network): K * acc^0.5 * slope,
  // iterated - carves a coherent valley network, not droplet scars.
  stream: number; streamIters: number;
  talus: number;       // thermal smoothing iterations
  talusAngle: number;  // slope threshold in 0..1 field units / cell
}

export const DEFAULTS: GenParams = {
  size: 257, seed: 7, freq: 1, detail: 1,
  noiseType: 0, warp: 0.6, curl: 0, ridge: 0, elong: 1,
  tilt: 0, tiltAxis: 'x',
  fault: 0, faultAngle: 30, glacier: 0, smoothIters: 0,
  flats: 0, padR: 40,
  bowlR: 0, bowlDepth: 0.4, plateauR: 0, plateauLift: 0.5, seaR: 0, seaDepth: 0.5,
  vscale: 1,
  droplets: 0, inertia: 0.3, erodeRate: 0.35, depositRate: 0.3,
  evap: 0.02, capacity: 4,
  stream: 0, streamIters: 3,
  talus: 0, talusAngle: 0.02,
};

const WORLD = 1500;
// Flat module constants: an array tuple literal inside a cell loop allocates
// eight fresh arrays per visited cell, which dominates the flood/talus scans.
const DIRS4 = [1, 0, -1, 0, 0, 1, 0, -1] as const;
const DIRS8 = [1, 0, -1, 0, 0, 1, 0, -1, 1, 1, 1, -1, -1, 1, -1, -1] as const;
const SQRT2 = Math.sqrt(2);
const DIRS8DIST = [1, 1, 1, 1, SQRT2, SQRT2, SQRT2, SQRT2] as const;

function lattice(ix: number, iz: number, oct: number, seed: number): number {
  const s = Math.sin(ix * 127.1 + iz * 311.7 + oct * 74.7 + seed * 19.3) * 43_758.5453;
  return s - Math.floor(s);
}
const fade = (t: number): number => t * t * (3 - 2 * t);
function noise(u: number, v: number, cells: number, oct: number, seed: number): number {
  const x = u * cells, z = v * cells;
  const x0 = ((Math.floor(x) % cells) + cells) % cells, z0 = ((Math.floor(z) % cells) + cells) % cells;
  const x1 = (x0 + 1) % cells, z1 = (z0 + 1) % cells;
  const fx = fade(x - Math.floor(x)), fz = fade(z - Math.floor(z));
  return lattice(x0, z0, oct, seed) * (1 - fx) * (1 - fz) +
    lattice(x1, z0, oct, seed) * fx * (1 - fz) +
    lattice(x0, z1, oct, seed) * (1 - fx) * fz +
    lattice(x1, z1, oct, seed) * fx * fz;
}

function mulberry(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6D_2B_79_F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_00_00_00_00;
  };
}

/** Raw synth field in 0..1 - no erosion. */
export function synthField(p: GenParams): Float32Array {
  const N = p.size;
  const OCT = [4, 9, 20, 44, 88].map((c) => Math.max(1, Math.round(c * p.freq)));
  const AMP = [1, 0.62, 0.38, 0.22, 0.12].map((a, i) => a * (i === 0 ? 1 : p.detail));
  // Noise archetypes - same octave ladder, different per-octave shaping.
  // billow: |n| rounded hills (no creases). swiss: ridge-amplified detail.
  // jordan: squared creases - sharp spine ridges.
  const shape = (n: number): number => {
    switch (p.noiseType) {
      case 1: { return Math.abs(n * 2 - 1); }                    // billow
      case 2: { const r = 1 - Math.abs(n * 2 - 1); return n + r * r * 0.5; } // swiss
      case 3: { const r = 1 - Math.abs(n * 2 - 1); return r * r * r; }       // jordan
      default: { return n; }                                    // fBm
    }
  };
  const fbmAt = (u: number, v: number): number => {
    let h = 0;
    for (let i = 0; i < OCT.length; i += 1) { h += shape(noise(u * p.elong, v, OCT[i]!, i, p.seed)) * AMP[i]!; }
    return h;
  };
  const ridgedAt = (u: number, v: number): number => {
    let h = 0, w = 1;
    for (let i = 0; i < OCT.length; i += 1) {
      const n = 1 - Math.abs(2 * noise(u * p.elong, v, OCT[i]!, i + 31, p.seed) - 1);
      h += n * n * w * AMP[i]!; w *= 0.85;
    }
    return h;
  };
  const fwarp = (u: number, v: number, k: number): number =>
    (noise(u + 1.7, v + 9.2, 3, 7, p.seed) - 0.5) * 2 * k;
  const twrap = (d: number, size: number): number => Math.min(d, size - d);
  const h = new Float32Array(N * N);
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const u = x / N, v = z / N;
      let wu = u, wv = v;
      if (p.warp > 0) {
        // Offset warp (genmap's) blended toward curl-of-potential warp -
        // the curl field is divergence-free, so features bend instead of
        // folding back over themselves.
        const e = 0.02;
        const pot = (a: number, b: number): number => noise(a + 1.7, b + 9.2, 4, 11, p.seed);
        const cx = (pot(u, v + e) - pot(u, v - e)) / (2 * e);
        const cz = -((pot(u + e, v) - pot(u - e, v)) / (2 * e));
        const cl = Math.hypot(cx, cz) || 1;
        const offX = (noise(u + 1.7, v + 9.2, 4, 11, p.seed) - 0.5);
        const offZ = (noise(u + 8.3, v + 2.8, 4, 12, p.seed) - 0.5);
        wu = u + p.warp * ((1 - p.curl) * offX * 0.25 + p.curl * (cx / cl) * 0.18);
        wv = v + p.warp * ((1 - p.curl) * offZ * 0.25 + p.curl * (cz / cl) * 0.18);
      }
      let hh = p.ridge > 0 ? fbmAt(wu, wv) * (1 - p.ridge) + ridgedAt(wu, wv) * p.ridge : fbmAt(wu, wv);
      if (p.tilt !== 0) { hh += p.tilt * ((p.tiltAxis === 'z' ? v : u) - 0.5); }
      const wx = (u - 0.5) * WORLD + fwarp(u, v, 1) * 45;
      const wz = (v - 0.5) * WORLD + fwarp(u + 5, v + 3, 1) * 45;
      const tdist = (fx: number, fz: number): number =>
        Math.hypot(twrap(Math.abs(wx - fx), WORLD), twrap(Math.abs(wz - fz), WORLD));
      if (p.bowlR > 0) {
        const t = Math.max(0, 1 - tdist(0, 0) / p.bowlR);
        hh -= p.bowlDepth * t * t * (3 - 2 * t);
      }
      if (p.plateauR > 0) {
        const t = Math.min(1, Math.max(0, (p.plateauR - tdist(0, 0)) / 60));
        const s = t * t * (3 - 2 * t);
        hh += p.plateauLift * s;
      }
      if (p.seaR > 0) {
        const t = Math.min(1, Math.max(0, (tdist(0, 0) - p.seaR) / 90));
        hh -= p.seaDepth * t;
      }
      h[z * N + x] = hh;
    }
  }
  // Normalize into 0..1 (the u8 dump uses the full range).
  let mn = Infinity, mx = -Infinity;
  for (const v of h) { if (v < mn) { mn = v; } if (v > mx) { mx = v; } }
  const inv = 1 / Math.max(1e-6, mx - mn);
  for (let i = 0; i < h.length; i += 1) { h[i] = (h[i] - mn) * inv; }
  return h;
}

/** Droplet hydraulic erosion (Beyer-style): each droplet follows the
 *  gradient, picks up sediment while it's steep+fast, drops it when it
 *  slows or ponds - carves drainage channels + deposits fans. Positions
 *  wrap toroidally so the eroded field stays tileable. */
export function erode(h: Float32Array, N: number, p: GenParams): void {
  const rand = mulberry(p.seed * 265_536_491);
  const at = (x: number, z: number): number =>
    h[(((Math.floor(z) % N) + N) % N) * N + (((Math.floor(x) % N) + N) % N)]!;
  const grad = (x: number, z: number, out: [number, number]): void => {
    out[0] = at(x + 1, z) - at(x - 1, z);
    out[1] = at(x, z + 1) - at(x, z - 1);
  };
  const spread = (x: number, z: number, dh: number): void => {
    const x0 = Math.floor(x), z0 = Math.floor(z), fx = x - x0, fz = z - z0;
    const w = [(1 - fx) * (1 - fz), fx * (1 - fz), (1 - fx) * fz, fx * fz];
    const idx = [[0, 0], [1, 0], [0, 1], [1, 1]];
    for (let i = 0; i < 4; i += 1) {
      const xi = ((x0 + idx[i]![0]) % N + N) % N, zi = ((z0 + idx[i]![1]) % N + N) % N;
      h[zi * N + xi] = h[zi * N + xi]! + dh * w[i]!;
    }
  };
  const g: [number, number] = [0, 0];
  for (let d = 0; d < p.droplets; d += 1) {
    let x = rand() * N, z = rand() * N;
    let dx = 0, dz = 0, vel = 1, water = 1, sed = 0;
    for (let step = 0; step < 60; step += 1) {
      grad(x, z, g);
      dx = dx * p.inertia - g[0] * (1 - p.inertia);
      dz = dz * p.inertia - g[1] * (1 - p.inertia);
      const dl = Math.hypot(dx, dz) || 1;
      dx /= dl; dz /= dl;
      const px = x, pz = z;
      x += dx; z += dz;
      if (x < 0 || x >= N - 1 || z < 0 || z >= N - 1) { break; }
      const dh = at(px, pz) - at(x, z);
      const cap = Math.max(dh, p.talusAngle) * vel * water * p.capacity;
      if (sed > cap || dh > 0) {
        const dep = dh > 0 ? Math.min(dh, sed) : (sed - cap) * p.depositRate;
        sed -= dep;
        spread(px, pz, dep);
      } else {
        const take = Math.min((cap - sed) * p.erodeRate, -dh);
        sed += take;
        spread(px, pz, -take);
      }
      vel = Math.sqrt(Math.max(0, vel * vel + dh * 4));
      water *= 1 - p.evap;
      if (water < 0.05) { break; }
    }
  }
}

// --- D8 drainage ---
// Priority-flood + steepest-descent receivers + upstream accumulation.
// The D8 network is the coherent version of droplet scars: every cell
// routes downhill, so the accumulation field IS the river map - and a
// rough proxy for where a capper's lines converge.

/** Priority-flood depression fill (Barnes): raise closed basins to their
 *  lowest outlet so every cell drains to the field's lowest point. The
 *  field is toroidal - seeding the tile border as ocean made every
 *  channel terminate at a fake edge wall, which read as seams. Returns
 *  a filled copy - the caller keeps eroding the real field, flood is
 *  only for routing. */
interface FloodFill { f: Float32Array; order: Int32Array }

function priorityFlood(h: Float32Array, N: number): FloodFill {
  const f = h.slice();
  const order = new Int32Array(N * N);
  let orderN = 0;
  const done = new Uint8Array(N * N);
  // Min-heap of cell indices ordered through f. Packing height+index
  // into one double corrupted the low bits for ordinary fractional
  // heights; every cell is pushed once, so the indirection costs nothing.
  const heap = new Int32Array(N * N);
  let heapN = 0;
  const less = (a: number, b: number): boolean => f[a]! < f[b]!;
  const push = (idx: number): void => {
    heap[heapN] = idx;
    heapN += 1;
    let i = heapN - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(heap[i]!, heap[p]!)) { break; }
      const t = heap[p]!;
      heap[p] = heap[i]!;
      heap[i] = t;
      i = p;
    }
  };
  const pop = (): number => {
    const top = heap[0]!;
    heapN -= 1;
    const last = heap[heapN]!;
    if (heapN > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let s = i;
        if (l < heapN && less(heap[l]!, heap[s]!)) { s = l; }
        if (r < heapN && less(heap[r]!, heap[s]!)) { s = r; }
        if (s === i) { break; }
        const t = heap[s]!;
        heap[s] = heap[i]!;
        heap[i] = t;
        i = s;
      }
    }
    return top;
  };
  // On a torus the only true outlet is the global minimum - the lowest
  // cell is the ocean every basin eventually spills toward.
  let lo = 0;
  for (let i = 1; i < N * N; i += 1) { if (f[i]! < f[lo]!) { lo = i; } }
  done[lo] = 1; push(lo);
  for (let pops = 0; pops < N * N; pops += 1) {
    const i = pop(), ih = f[i]!;
    order[orderN] = i; orderN += 1;
    const x = i % N, z = Math.trunc(i / N);
    for (let k = 0; k < DIRS8.length; k += 2) {
      const dx = DIRS8[k]!, dz = DIRS8[k + 1]!;
      const xw = x + dx, zw = z + dz;
      let nx = xw;
      if (nx < 0) { nx = N - 1; } else if (nx === N) { nx = 0; }
      let nz = zw;
      if (nz < 0) { nz = N - 1; } else if (nz === N) { nz = 0; }
      const ni = nz * N + nx;
      if (done[ni]) { continue; }
      done[ni] = 1;
      if (f[ni]! < ih) { f[ni] = ih + 1e-6; } // fill the pit to the spill level
      push(ni);
    }
  }
  if (orderN !== N * N) {throw new Error(`priority flood visited ${orderN}/${N * N} cells`);}
  return { f, order };
}

export interface Drainage {
  acc: Float32Array;   // upstream cell count per cell
  rec: Int32Array;     // receiver index per cell (-1 = no downhill neighbor; the torus outlet)
}

export function drainage(h: Float32Array, N: number): Drainage {
  const { f, order } = priorityFlood(h, N);
  const rec = new Int32Array(N * N).fill(-1);
  const acc = new Float32Array(N * N).fill(1);
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const i = z * N + x;
      let worst = 0, wn = -1;
      for (let k = 0; k < DIRS8.length; k += 2) {
        const dx = DIRS8[k]!, dz = DIRS8[k + 1]!;
        const xw = x + dx, zw = z + dz;
        let nx = xw;
        if (nx < 0) { nx = N - 1; } else if (nx === N) { nx = 0; }
        let nz = zw;
        if (nz < 0) { nz = N - 1; } else if (nz === N) { nz = 0; }
        const ni = nz * N + nx;
        const d = (f[i]! - f[ni]!) / DIRS8DIST[k >> 1]!;
        if (d > worst) { worst = d; wn = ni; }
      }
      rec[i] = wn;
    }
  }
  // Accumulate upstream→downstream: the flood pops cells in ascending
  // filled height, so reversing its order is the same descending pass the
  // sort produced without an O(N^2 log N) ordering step. Equal-height
  // cells never receive from each other (the slope test is strict), so
  // tie order cannot change the result.
  for (let oi = order.length - 1; oi >= 0; oi -= 1) {
    const i = order[oi]!;
    const r = rec[i];
    if (r >= 0) { acc[r] = acc[r]! + acc[i]!; }
  }
  return { acc, rec };
}

/** Stream-power incision: each step cuts `stream · acc^0.5 · slope` along
 *  the D8 network - where drainage converges the channel deepens, so a
 *  coherent valley system appears instead of noise gullies. Cutting is
 *  floor-limited at the receiver so channels never carve closed pits. */
export function streamPower(h: Float32Array, N: number, p: GenParams): void {
  if (p.stream <= 0) { return; }
  for (let it = 0; it < p.streamIters; it += 1) {
    const { acc, rec } = drainage(h, N);
    const src = h.slice();
    for (let i = 0; i < N * N; i += 1) {
      const r = rec[i];
      if (r < 0) { continue; }
      // Toroidal step - a receiver across the seam is one cell away, not N.
      let dx = (i % N) - (r % N), dz = Math.trunc(i / N) - Math.trunc(r / N);
      if (dx > N / 2) { dx -= N; } else if (dx < -N / 2) { dx += N; }
      if (dz > N / 2) { dz -= N; } else if (dz < -N / 2) { dz += N; }
      const dist = Math.hypot(dx, dz);
      const slope = (src[i]! - src[r]!) / dist;
      const cut = p.stream * Math.sqrt(acc[i]!) * Math.max(0, slope) * 0.02;
      h[i] = Math.max(src[r]!, src[i]! - cut);
    }
  }
}

/** One cell of the talus slide: find the steepest downhill neighbor and
 *  shed half the excess slope onto it. */
function talusCell(h: Float32Array, src: Float32Array, x: number, z: number, N: number, angle: number): void {
  const i = z * N + x;
  let worst = 0, wn = -1;
  for (let k = 0; k < DIRS4.length; k += 2) {
    const dx = DIRS4[k]!, dz = DIRS4[k + 1]!;
    const ni = (((z + dz) % N + N) % N) * N + (((x + dx) % N + N) % N);
    const d = src[i]! - src[ni]!;
    if (d > worst) { worst = d; wn = ni; }
  }
  if (worst > angle && wn >= 0) {
    const move = (worst - angle) * 0.5;
    h[i] = h[i]! - move; h[wn] = h[wn]! + move;
  }
}

/** Thermal talus pass - material on slopes steeper than the angle slides
 *  to the downhill neighbor. Builds the repose aprons under cliffs. */
export function talusPass(h: Float32Array, N: number, p: GenParams): void {
  for (let it = 0; it < p.talus; it += 1) {
    const src = h.slice();
    for (let z = 0; z < N; z += 1) {
      for (let x = 0; x < N; x += 1) {
        talusCell(h, src, x, z, N, p.talusAngle);
      }
    }
  }
}

/** Seeded fault scarp - the field offsets across a line through the
 *  tile center at faultAngle. A noise wiggle on the boundary keeps it
 *  from reading as a machined seam; the offset is a fraction of the
 *  field's 0..1 range. */
export function faultPass(h: Float32Array, N: number, p: GenParams): void {
  if (p.fault === 0) { return; }
  const a = p.faultAngle * Math.PI / 180;
  const nx = Math.cos(a), nz = Math.sin(a);
  const wig = (t: number): number => (Math.sin(t * 9.7 + p.seed * 1.3) + Math.sin(t * 4.1 + p.seed * 2.9)) * 0.03;
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const u = x / N - 0.5, v = z / N - 0.5;
      const d = u * nx + v * nz + wig(u * -nz + v * nx); // signed dist to the fault line
      const t = Math.min(1, Math.abs(d) / 0.02);         // 0.02-tile shear zone
      const s = t * t * (3 - 2 * t);
      h[z * N + x] = h[z * N + x]! + (d > 0 ? 1 : -1) * p.fault * 0.5 * s;
    }
  }
}

/** Lowest height in the wrapped wxw window around (x,z). Kept for
 *  sparse radii: rasterizing a whole separable layer costs more than a
 *  handful of direct windows there. */
function windowLow(src: Float32Array, x: number, z: number, w: number, N: number): number {
  let lo = Infinity;
  for (let dz = -w; dz <= w; dz += 1) {
    for (let dx = -w; dx <= w; dx += 1) {
      const v = src[(((z + dz) % N + N) % N) * N + (((x + dx) % N + N) % N)]!;
      if (v < lo) { lo = v; }
    }
  }
  return lo;
}

/** Sliding minima over one wrapped line. `firstEnd` is the duplicated-
 *  line index where the first output window ends; outputs land strided
 *  so rows and columns share the same scan. */
interface MinOut { out: Float32Array; start: number; stride: number }

function scanMinima(line: Float32Array, lineLen: number, width: number, firstEnd: number, count: number, dest: MinOut): void {
  const cap = width + 1;
  const dq = new Int32Array(cap);
  let qh = 0, qn = 0, emitted = 0;
  for (let j = 0; j < lineLen && emitted < count; j += 1) {
    const start = j - width + 1;
    while (qn > 0 && dq[qh]! < start) { qh = (qh + 1) % cap; qn -= 1; }
    while (qn > 0) {
      const back = (qh + qn - 1) % cap;
      if (line[dq[back]!]! < line[j]!) { break; }
      qn -= 1;
    }
    dq[(qh + qn) % cap] = j;
    qn += 1;
    if (j >= firstEnd) {
      dest.out[dest.start + (j - firstEnd) * dest.stride] = line[dq[qh]!]!;
      emitted += 1;
    }
  }
}

/** Exact wrapped square-box minimum, separable horizontal+vertical.
 *  `tmp` is horizontal-pass storage; out may not alias src. */
function boxMinWrap(src: Float32Array, N: number, r: number, out: Float32Array, tmp: Float32Array): void {
  const width = 2 * r + 1;
  const lineLen = 2 * N + r;
  const line = new Float32Array(lineLen);
  const firstEnd = N + r;
  const rowOut: MinOut = { out: tmp, start: 0, stride: 1 };
  const colOut: MinOut = { out, start: 0, stride: N };
  for (let z = 0; z < N; z += 1) {
    for (let j = 0; j < lineLen; j += 1) {line[j] = src[z * N + (j % N)]!;}
    rowOut.start = z * N;
    scanMinima(line, lineLen, width, firstEnd, N, rowOut);
  }
  for (let x = 0; x < N; x += 1) {
    for (let j = 0; j < lineLen; j += 1) {line[j] = tmp[(j % N) * N + x]!;}
    colOut.start = x;
    scanMinima(line, lineLen, width, firstEnd, N, colOut);
  }
}

/** Test seam + standalone use: exact wrapped box minima for one radius. */
export function boxMinimaWrap(src: Float32Array, N: number, r: number): Float32Array {
  const out = new Float32Array(N * N);
  boxMinWrap(src, N, r, out, new Float32Array(N * N));
  return out;
}

/** Glacial-lite U-troughs - the cheap-but-true version: the D8 spine's
 *  high-accumulation cells get polished toward the lowest local height
 *  over a width that grows with flow - wide flat floored channels
 *  (the U-valley read) without an ice sim. */
export function glacierPass(h: Float32Array, N: number, p: GenParams): void {
  if (p.glacier <= 0) { return; }
  const { acc } = drainage(h, N);
  let accMax = 1;
  for (const a of acc) { if (a > accMax) { accMax = a; } }
  const src = h.slice();
  // Width depends on accumulation. Count the radius distribution first:
  // a dense radius wins as an exact separable whole-field layer, while a
  // sparse radius is cheaper as the old direct windows. Both branches are
  // exact, so the crossover is a cost model rather than an approximation.
  const widths = new Uint8Array(N * N);
  const polish = new Float64Array(N * N);
  const counts = new Uint32Array(10);
  for (let i = 0; i < N * N; i += 1) {
    const t = (acc[i]! / accMax) ** 0.3;
    if (t < 0.08) { continue; }
    const w = Math.round(2 + t * 7); // trunk channels polish widest
    widths[i] = w;
    polish[i] = t;
    counts[w] = counts[w]! + 1;
  }
  // The layer is about four line scans per cell, but each scan step is
  // costlier than one direct window read; measured crossover is nearer 8.
  const layerCost = 8 * N * N;
  const useLayer: boolean[] = [];
  for (let w = 2; w <= 9; w += 1) {
    useLayer[w] = counts[w]! * (2 * w + 1) * (2 * w + 1) > layerCost;
  }
  const mins: (Float32Array | undefined)[] = [];
  const tmp = new Float32Array(N * N);
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const i = z * N + x;
      const w = widths[i]!;
      if (w === 0) { continue; }
      let lo: number;
      if (useLayer[w]) {
        let layer = mins[w];
        if (!layer) {
          layer = new Float32Array(N * N);
          boxMinWrap(src, N, w, layer, tmp);
          mins[w] = layer;
        }
        lo = layer[i]!;
      } else {
        lo = windowLow(src, x, z, w, N);
      }
      const t = polish[i]!;
      h[i] = src[i]! + (lo - src[i]!) * p.glacier * t;
    }
  }
}

/** Playa/lakebed flats - wherever the local relief inside a ~radius
 *  window is shallower than maxFill, pull every cell toward the
 *  neighborhood's lowest point. Shallow bowls level to their floor;
 *  the flats inherit the basin's real shape, not a pad disc. (The
 *  earlier flood-fill version only touched *closed* basins - carved
 *  terrain drains out, so it barely did anything.) Separable box
 *  min/max keeps it O(N²) instead of O(N²·r²). */
export function playaPass(h: Float32Array, N: number, maxFill = 0.04, radius = 10): void {
  const tmn = new Float32Array(N * N), tmx = new Float32Array(N * N);
  const mn = new Float32Array(N * N), mx = new Float32Array(N * N);
  const R = Math.round(radius);
  for (let z = 0; z < N; z += 1) { // horizontal pass
    for (let x = 0; x < N; x += 1) {
      let lo = Infinity, hi = -Infinity;
      for (let d = -R; d <= R; d += 1) {
        const v = h[z * N + (((x + d) % N + N) % N)]!;
        if (v < lo) { lo = v; } if (v > hi) { hi = v; }
      }
      tmn[z * N + x] = lo; tmx[z * N + x] = hi;
    }
  }
  for (let z = 0; z < N; z += 1) { // vertical pass
    for (let x = 0; x < N; x += 1) {
      let lo = Infinity, hi = -Infinity;
      for (let d = -R; d <= R; d += 1) {
        const i = (((z + d) % N + N) % N) * N + x;
        if (tmn[i]! < lo) { lo = tmn[i]!; } if (tmx[i]! > hi) { hi = tmx[i]!; }
      }
      mn[z * N + x] = lo; mx[z * N + x] = hi;
    }
  }
  for (let i = 0; i < N * N; i += 1) {
    const rel = mx[i]! - mn[i]!;
    if (rel >= maxFill) { continue; }
    const w = 1 - rel / maxFill;
    const s = w * w * (3 - 2 * w);
    h[i] = h[i]! + (mn[i]! - h[i]!) * s;
  }
}

/** Aeolian drift - sand creeps downwind off windward faces and piles
 *  on the lee side. rate = per-cell transport when downwind is lower,
 *  creep = constant flat-ground saltation. Cheap longitudinal-dune
 *  read; repeat clicks elongate the ridges along `dir`. */
export function dunesPass(h: Float32Array, N: number, iters = 30, dir = 0.8, rate = 0.04, creep = 0.0012): void {
  const dx = Math.round(Math.cos(dir)), dz = Math.round(Math.sin(dir));
  for (let it = 0; it < iters; it += 1) {
    const src = h.slice();
    for (let z = 0; z < N; z += 1) {
      for (let x = 0; x < N; x += 1) {
        const i = z * N + x;
        const j = (((z + dz) % N + N) % N) * N + (((x + dx) % N + N) % N);
        const move = (src[i]! - src[j]!) * rate + creep;
        if (move <= 0) { continue; }
        h[i] = Math.max(0, h[i]! - move); h[j] = Math.min(1, h[j]! + move);
      }
    }
  }
}

/** Terrace - quantize heights into steps with a noise jitter on the
 *  risers so the benches don't read machined. Farmland/badlands look. */
export function terracePass(h: Float32Array, N: number, steps = 9, jitter = 0.4, seed = 7): void {
  const step = 1 / steps;
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const i = z * N + x;
      const u = x / N, v = z / N;
      const j = (noise(u * 6, v * 6, 8, 3, seed) - 0.5) * step * jitter;
      const t = Math.round(h[i]! / step) * step + j;
      h[i] = h[i]! + (t - h[i]!) * 0.85;
    }
  }
}

/** Cliff carving - accentuate cells already steeper than threshold:
 *  high side lifts, low side drops. Benches and escarpments without
 *  touching flat ground. */
export function cliffPass(h: Float32Array, N: number, thresh = 0.02, k = 0.5): void {
  const src = h.slice();
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const i = z * N + x;
      const avg = (src[z * N + ((x - 1 + N) % N)]! + src[z * N + ((x + 1) % N)]!
        + src[((z - 1 + N) % N) * N + x]! + src[((z + 1) % N) * N + x]!) * 0.25;
      const d = src[i]! - avg;
      if (Math.abs(d) > thresh) { h[i] = src[i]! + d * k; }
    }
  }
}

/** Alluvial fans - cells steeper than thresh shed a share of their drop
 *  onto the downhill neighbor. Sediment collects at slope breaks =
 *  fans at valley mouths. */
export function fanPass(h: Float32Array, N: number, thresh = 0.012, rate = 0.35): void {
  const src = h.slice();
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const i = z * N + x;
      let wn = -1, worst = 0;
      for (let k = 0; k < DIRS8.length; k += 2) {
        const dx = DIRS8[k]!, dz = DIRS8[k + 1]!;
        const ni = (((z + dz) % N + N) % N) * N + (((x + dx) % N + N) % N);
        const d = src[i]! - src[ni]!;
        if (d > worst) { worst = d; wn = ni; }
      }
      if (worst > thresh) { h[wn] = h[wn]! + (worst - thresh) * rate; }
    }
  }
}

/** Flood - clamp everything below `level` to it: instant flat seabed
 *  and a coherent coastline. */
export function floodPass(h: Float32Array, N: number, level = 0.28): void {
  for (let i = 0; i < N * N; i += 1) { if (h[i]! < level) { h[i] = level; } }
}

/** Karst dissolve - seeded sinkholes: smooth wells with no raised rim
 *  (dolines, not craters). */
export function sinkPass(h: Float32Array, N: number, sinks = 8, radius = 24, depth = 0.12, seed = 11): void {
  const rand = mulberry(seed * 747_796_405);
  const texel = WORLD / N;
  for (let i = 0; i < sinks; i += 1) {
    const cx = Math.floor(rand() * N), cz = Math.floor(rand() * N);
    const r = radius * (0.5 + rand()), d = depth * (0.6 + rand() * 0.8);
    const rCells = Math.max(2, Math.round(r / texel));
    for (let dz = -rCells; dz <= rCells; dz += 1) {
      for (let dx = -rCells; dx <= rCells; dx += 1) {
        const dd = Math.hypot(dx, dz) * texel;
        if (dd > r) { continue; }
        const t = Math.min(1, Math.max(0, 1 - dd / r));
        const idx = (((cz + dz) % N + N) % N) * N + (((cx + dx) % N + N) % N);
        h[idx] = Math.max(0, h[idx]! - d * t * t * (3 - 2 * t));
      }
    }
  }
}

/** Ridge sharpen - unsharp mask on local maxima only. Brings back the
 *  crests that creep/erosion rounds off. */
export function sharpenPass(h: Float32Array, N: number, k = 0.45): void {
  const src = h.slice();
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const i = z * N + x;
      const avg = (src[z * N + ((x - 1 + N) % N)]! + src[z * N + ((x + 1) % N)]!
        + src[((z - 1 + N) % N) * N + x]! + src[((z + 1) % N) * N + x]!) * 0.25;
      const d = src[i]! - avg;
      if (d > 0) { h[i] = src[i]! + d * k; }
    }
  }
}

/** Fold - parallel bent ridges along an axis. A triangle wave gives
 *  sharp fold crests with linear limbs (folded strata), wiggled so the
 *  ridge lines wander like real orogeny instead of straight comb teeth. */
export function foldPass(h: Float32Array, N: number, amp = 0.12, folds = 4, dir = 0.5, seed = 13): void {
  const cx = Math.cos(dir), sz = Math.sin(dir);
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const u = x / N, v = z / N;
      const wig = (noise(u, v, 3, 5, seed) - 0.5) * 0.6;
      const tr = (u * cx + v * sz) * folds + wig;
      const t = tr - Math.floor(tr); // proper wrap - JS % keeps the sign
      const tri = 1 - Math.abs(t * 2 - 1); // triangle crest
      h[z * N + x] = h[z * N + x]! + amp * tri;
    }
  }
}

/** Plates - jittered voronoi regions, each with its own flat elevation
 *  offset. Flat inside each plate, a step fault at boundaries. */
export function platesPass(h: Float32Array, N: number, cells = 26, amp = 0.14, seed = 19): void {
  const rand = mulberry(seed * 7919);
  const px: number[] = [], pz: number[] = [], off: number[] = [];
  // Fully random centers - grid-jittered seeds made every plate a
  // square-ish block with borders hugging the grid lines (the quilt look).
  for (let p = 0; p < cells; p += 1) {
    px.push(rand()); pz.push(rand());
    off.push((rand() * 2 - 1) * amp);
  }
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const u = x / N, v = z / N;
      let d1 = Infinity, d2 = Infinity, near = 0;
      for (let p = 0; p < px.length; p += 1) {
        // Toroidal distance - plate offsets must agree across the wrap
        // seam or the field stops tiling.
        const du = Math.min(Math.abs(u - px[p]!), 1 - Math.abs(u - px[p]!));
        const dv = Math.min(Math.abs(v - pz[p]!), 1 - Math.abs(v - pz[p]!));
        const dd = Math.hypot(du, dv);
        if (dd < d1) { d2 = d1; d1 = dd; near = p; } else if (dd < d2) { d2 = dd; }
      }
      // Full offset inside the plate, tapering across the boundary band.
      const w = Math.min(1, Math.max(0, (d2 - d1) / 0.06));
      h[z * N + x] = h[z * N + x]! + off[near]! * w;
    }
  }
}

/** Canyon - a wandering deep channel carved along a noise-steered walk.
 *  Direction persists with noise wobble, so it meanders like a river
 *  canyon rather than a straight slot. */
export function canyonPass(h: Float32Array, N: number, depth = 0.22, width = 8, seed = 23): void {
  const rand = mulberry(seed * 747_796_405);
  const texel = WORLD / N;
  let x = rand() * N, z = rand() * N, a = rand() * Math.PI * 2;
  const rCells = Math.max(2, Math.round(width / texel));
  for (let s = 0; s < N * 1.6; s += 1) {
    a += (noise(x / N, z / N, 3, 5, seed) - 0.5) * 0.9;
    x += Math.cos(a); z += Math.sin(a);
    const cx = Math.round(((x % N) + N) % N), cz = Math.round(((z % N) + N) % N);
    for (let dz = -rCells; dz <= rCells; dz += 1) {
      for (let dx = -rCells; dx <= rCells; dx += 1) {
        const dd = Math.hypot(dx, dz);
        if (dd > rCells) { continue; }
        const t = 1 - dd / rCells;
        const idx = (((cz + dz) % N + N) % N) * N + (((cx + dx) % N + N) % N);
        h[idx] = Math.max(0, h[idx]! - depth * t * t * (3 - 2 * t) * 0.12);
      }
    }
  }
}

/** Snowpack - deposit on high, low-slope cells: ridges pick up cornices,
 *  steep faces stay bare. */
export function snowPass(h: Float32Array, N: number, line = 0.55, amt = 0.05): void {
  const src = h.slice();
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const i = z * N + x;
      const avg = (src[z * N + ((x - 1 + N) % N)]! + src[z * N + ((x + 1) % N)]!
        + src[((z - 1 + N) % N) * N + x]! + src[((z + 1) % N) * N + x]!) * 0.25;
      const slope = Math.abs(src[i]! - avg);
      const hi = Math.min(1, Math.max(0, (src[i]! - line) / 0.15));
      const flat = 1 - Math.min(1, slope / 0.03);
      h[i] = Math.min(1, src[i]! + amt * hi * flat);
    }
  }
}

/** Lake - fill genuinely closed basins (priority-flood pits) to their
 *  spill level. Playa's complement: real water bodies, not flats. */
export function lakePass(h: Float32Array, N: number, minFill = 0.006): void {
  const { f } = priorityFlood(h, N);
  for (let i = 0; i < N * N; i += 1) {
    const fill = f[i]! - h[i]!;
    if (fill > minFill) { h[i] = f[i]!; }
  }
}

/** Pitfill - lake's masked cousin: fills only NARROW sealed pits
 *  (boreholes sims leave behind), leaving wide canyons and draining
 *  channels alone. Mask = local blur sits >thresh above the cell -
 *  a borehole's neighborhood is mostly its rim so blur is high; a
 *  canyon floor's blur includes itself so it stays small. */
export function pitPass(h: Float32Array, N: number, thresh = 0.06, R = 10): void {
  const { f } = priorityFlood(h, N);
  const src = h.slice();
  // Summed-area table: the local-mean mask was O(N²·R²) - ~1s at 513².
  // SAT turns each cell's box mean into 4 lookups regardless of R.
  const sat = new Float64Array((N + 1) * (N + 1));
  for (let z = 0; z < N; z += 1) {
    let run = 0;
    for (let x = 0; x < N; x += 1) {
      run += src[z * N + x]!;
      sat[(z + 1) * (N + 1) + x + 1] = sat[z * (N + 1) + x + 1]! + run;
    }
  }
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      // Clamped box - edge cells get a smaller window, which only blurs
      // the mask boundary, not the flood result.
      const x0 = Math.max(0, x - R), x1 = Math.min(N - 1, x + R);
      const z0 = Math.max(0, z - R), z1 = Math.min(N - 1, z + R);
      const sum = sat[(z1 + 1) * (N + 1) + x1 + 1]! - sat[z0 * (N + 1) + x1 + 1]!
        - sat[(z1 + 1) * (N + 1) + x0]! + sat[z0 * (N + 1) + x0]!;
      const n = (x1 - x0 + 1) * (z1 - z0 + 1);
      const i = z * N + x;
      if (sum / n - src[i]! > thresh && f[i]! > src[i]!) { h[i] = f[i]!; }
    }
  }
}

/** Sand - uniform grain rain settling to repose: every column gets the
 *  same sky-dose, but grains on slopes slide downhill until stable, so
 *  bowls bank up and crests stay thin. Talus without needing cliffs. */
export function sandPass(h: Float32Array, N: number, dose = 0.02, repose = 0.06, iters = 40): void {
  for (let i = 0; i < N * N; i += 1) { h[i]! += dose; }
  const src = h;
  for (let it = 0; it < iters; it += 1) {
    let moved = 0;
    for (let z = 0; z < N; z += 1) {
      for (let x = 0; x < N; x += 1) {
        moved += sandCell(src, N, z, x, repose);
      }
    }
    if (moved < 1e-6) {break;}
  }
}

// Flow toward the steepest sub-repose neighbor - same avalanche
// rule scree uses, just fed by a sky-dose instead of a cliff.
// Returns the amount moved this cell.
function sandCell(src: Float32Array, N: number, z: number, x: number, repose: number): number {
  const i = z * N + x;
  const c = src[i]!;
  // Wrapped neighbor indices first - values and targets share one table.
  const nbs = [z * N + (x + 1) % N, z * N + (x - 1 + N) % N,
    ((z + 1) % N) * N + x, ((z - 1 + N) % N) * N + x];
  let k = -1, lo = c;
  for (let j = 0; j < 4; j += 1) { if (src[nbs[j]!]! < lo) { lo = src[nbs[j]!]!; k = j; } }
  if (k < 0 || c - lo <= repose) {return 0;}
  const d = (c - lo - repose) * 0.4;
  src[i] = c - d; src[nbs[k]!] = src[nbs[k]!]! + d;
  return d;
}

/** Slump - collapse steep cells toward their neighborhood mean. Hillside
 *  lobes instead of sharp cliffs; flat ground untouched. */
export function slumpPass(h: Float32Array, N: number, thresh = 0.03, k = 0.5): void {
  const src = h.slice();
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const i = z * N + x;
      const avg = (src[z * N + ((x - 1 + N) % N)]! + src[z * N + ((x + 1) % N)]!
        + src[((z - 1 + N) % N) * N + x]! + src[((z + 1) % N) * N + x]!) * 0.25;
      const d = avg - src[i]!;
      if (Math.abs(d) > thresh) { h[i] = src[i]! + d * k; }
    }
  }
}

/** Rugged - amplify existing mid-frequency detail both ways: bumps get
 *  bumpier, dips get dipper, landform silhouette preserved. */
export function ruggedPass(h: Float32Array, N: number, k = 0.9, R = 3): void {
  const src = h.slice();
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      let sum = 0, cnt = 0;
      for (const [dx, dz] of [[-R, 0], [R, 0], [0, -R], [0, R], [-R, -R], [R, R], [-R, R], [R, -R]]) {
        sum += src[(((z + dz) % N + N) % N) * N + (((x + dx) % N + N) % N)]!; cnt += 1;
      }
      const i = z * N + x;
      h[i] = src[i]! + (src[i]! - sum / cnt) * k;
    }
  }
}

/** Canyonize - sigmoid contrast around the median: lows drop, highs
 *  lift, flats split. s scales how hard the tails compress. */
export function contrastPass(h: Float32Array, N: number, s = 4): void {
  for (let i = 0; i < N * N; i += 1) {
    h[i] = 0.5 + 0.5 * Math.tanh((h[i]! - 0.5) * s);
  }
}

/** Stretch - renormalize the field to fill 0..1. Verbs compress the
 *  range over time; this restores the full u8 export span. */
export function stretchPass(h: Float32Array, N: number): void {
  let mn = Infinity, mx = -Infinity;
  for (const v of h) { if (v < mn) { mn = v; } if (v > mx) { mx = v; } }
  const inv = 1 / Math.max(1e-6, mx - mn);
  for (let i = 0; i < N * N; i += 1) { h[i] = (h[i]! - mn) * inv; }
}

/** Carve a short downhill channel outward from the breach - each step
 *  dips just below the previous cell so water actually flows out. */
function carveBreachChannel(h: Float32Array, r: number, N: number, margin: number): void {
  let x = r % N, z = Math.trunc(r / N);
  let prevH = h[r]!;
  for (let s = 0; s < Math.round(N / 6); s += 1) {
    let bn = -1, best = 0;
    for (let k = 0; k < DIRS8.length; k += 2) {
      const dx = DIRS8[k]!, dz = DIRS8[k + 1]!;
      const ni = (((z + dz) % N + N) % N) * N + (((x + dx) % N + N) % N);
      const d = h[z * N + x]! - h[ni]!;
      if (d > best) { best = d; bn = ni; }
    }
    if (bn < 0) { break; }
    h[bn] = Math.min(h[bn]!, prevH - margin);
    prevH = h[bn]!;
    x = bn % N; z = Math.trunc(bn / N);
  }
}

/** Connected-component labeling of the pit mask (4-conn flood). */
function labelPitComponents(pit: Uint8Array, N: number): { comp: Int32Array; nComp: number } {
  const comp = new Int32Array(N * N).fill(-1);
  let nComp = 0;
  for (let s = 0; s < N * N; s += 1) {
    if (!pit[s] || comp[s] >= 0) { continue; }
    const stack = [s]; comp[s] = nComp;
    while (stack.length > 0) {
      const i = stack.pop()!;
      const x = i % N, z = Math.trunc(i / N);
      for (let k = 0; k < DIRS4.length; k += 2) {
        const dx = DIRS4[k]!, dz = DIRS4[k + 1]!;
        const ni = (((z + dz) % N + N) % N) * N + (((x + dx) % N + N) % N);
        if (pit[ni] && comp[ni] < 0) { comp[ni] = nComp; stack.push(ni); }
      }
    }
    nComp += 1;
  }
  return { comp, nComp };
}

/** Lowest rim cell per basin (8-conn scan outside the component) plus
 *  the spill level the basin dams. */
function findBasinRims(h: Float32Array, f: Float32Array, comp: Int32Array, nComp: number, N: number): { rim: Int32Array; spill: Float64Array } {
  const rim = new Int32Array(nComp).fill(-1);
  const rimH = new Float64Array(nComp).fill(Infinity);
  const spill = new Float64Array(nComp);
  for (let i = 0; i < N * N; i += 1) {
    const c = comp[i];
    if (c < 0) { continue; }
    spill[c] = f[i]!;
    const x = i % N, z = Math.trunc(i / N);
    for (let k = 0; k < DIRS8.length; k += 2) {
      const dx = DIRS8[k]!, dz = DIRS8[k + 1]!;
      const ni = (((z + dz) % N + N) % N) * N + (((x + dx) % N + N) % N);
      if (comp[ni] !== c && h[ni]! < rimH[c]!) { rimH[c] = h[ni]!; rim[c] = ni; }
    }
  }
  return { rim, spill };
}

/** Breach - Flow Restructure-lite: every closed basin gets ONE outlet.
 *  priorityFlood marks the pits; each connected basin's lowest rim
 *  cell is cut to just below its spill level, then a short channel is
 *  carved downhill so the breach reads as a canyon gap, not a notch. */
export function breachPass(h: Float32Array, N: number, minFill = 0.01, margin = 0.008): void {
  const { f } = priorityFlood(h, N);
  const pit = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i += 1) { if (f[i]! - h[i]! > minFill) { pit[i] = 1; } }
  // Label pit components (4-conn, non-toroidal - edge basins still label fine).
  const { comp, nComp } = labelPitComponents(pit, N);
  // Lowest rim cell per basin + the spill level it dams.
  const { rim, spill } = findBasinRims(h, f, comp, nComp, N);
  for (let c = 0; c < nComp; c += 1) {
    const r = rim[c];
    if (r < 0) { continue; }
    h[r] = Math.min(h[r]!, spill[c]! - margin); // cut the saddle
    carveBreachChannel(h, r, N, margin);
  }
}

/** Diffusion creep - a laplacian softening pass. The gentle sibling of
 *  talus (which only slides the steep cells): rounds ridge crests and
 *  kills the noise carpet without removing relief. */
export function smoothPass(h: Float32Array, N: number, iters: number): void {
  for (let it = 0; it < iters; it += 1) {
    const src = h.slice();
    for (let z = 0; z < N; z += 1) {
      for (let x = 0; x < N; x += 1) {
        const i = z * N + x;
        const l = src[z * N + ((x - 1 + N) % N)]!, r = src[z * N + ((x + 1) % N)]!;
        const u = src[((z - 1 + N) % N) * N + x]!, d = src[((z + 1) % N) * N + x]!;
        h[i] = src[i]! + (l + r + u + d - src[i]! * 4) * 0.12;
      }
    }
  }
}

/** Base pads - seeded spots levelled to their own centre inside padR
 *  meters (genmap's --flats, but positions roll off the seed). Runs
 *  dead last: a pad survives erosion and carves so a stand always has
 *  flat ground to sit on. */
export function flatsPass(h: Float32Array, N: number, p: GenParams): void {
  if (p.flats <= 0) { return; }
  const rand = mulberry(p.seed * 9_171_613);
  const cells = p.padR / (WORLD / N);
  for (let i = 0; i < p.flats; i += 1) {
    const cx = Math.floor(rand() * N), cz = Math.floor(rand() * N);
    const target = h[cz * N + cx]!;
    for (let z = 0; z < N; z += 1) {
      for (let x = 0; x < N; x += 1) {
        // Toroidal distance so a pad near the edge wraps cleanly.
        const dx = Math.min(Math.abs(x - cx), N - Math.abs(x - cx));
        const dz = Math.min(Math.abs(z - cz), N - Math.abs(z - cz));
        const d = Math.hypot(dx, dz);
        if (d > cells) { continue; }
        const t = 1 - d / cells;
        const w = t * t * (3 - 2 * t);
        const idx = z * N + x;
        h[idx] = h[idx]! * (1 - w) + target * w;
      }
    }
  }
}

/** Rockfall verb - port of _tools/mapbake/simrock.js: a seeded rock drops,
 *  walks steepest descent until the slope is under repose, then carves a
 *  warped crater (smoothstep well + debris rim). Depths in 0..1 field. */
export function rockPass(h: Float32Array, N: number, o: { rocks?: number; radius?: number; depth?: number; rim?: number; warp?: number; seed?: number }): void {
  const rand = mulberry((o.seed ?? 7) * 747_796_405);
  const texel = WORLD / N;
  const rocks = o.rocks ?? 3, baseR = o.radius ?? 36;
  const depth = o.depth ?? 0.18, rimRaise = o.rim ?? 0.08, warp = o.warp ?? 0.3;
  const tanRepose = Math.tan(33 * Math.PI / 180);
  const hgt = (x: number, z: number): number =>
    h[(((z % N) + N) % N) * N + (((x % N) + N) % N)]!;
  const settle = (x0: number, z0: number): { x: number; z: number } => {
    let x = x0, z = z0;
    for (let s = 0; s < 60; s += 1) {
      let bestSlope = 0, bx = 0, bz = 0;
      for (let dz = -1; dz <= 1; dz += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dz) {continue;}
          const sl = (hgt(x, z) - hgt(x + dx, z + dz)) / (Math.hypot(dx, dz) * texel);
          if (sl > bestSlope) { bestSlope = sl; bx = dx; bz = dz; }
        }
      }
      if (bestSlope <= tanRepose) {break;}
      x += bx; z += bz;
    }
    return { x: ((x % N) + N) % N, z: ((z % N) + N) % N };
  };
  for (let i = 0; i < rocks; i += 1) {
    const rx = Math.floor(rand() * N), rz = Math.floor(rand() * N);
    const r = baseR * (0.6 + rand() * 0.8);
    const d = depth * (0.7 + rand() * 0.6), rm = rimRaise * (0.7 + rand() * 0.6);
    const c = settle(rx, rz);
    // Real impacts aren't circular: an oblique footprint (rotated
    // ellipse), a lobate rim that breaches on some arcs, and a rough
    // floor - a clean analytic bowl reads as machined, not struck.
    const rot = rand() * Math.PI * 2, cr = Math.cos(rot), sr = Math.sin(rot);
    const aspect = 0.62 + rand() * 0.7;                 // <1 = oblique hit
    const lobeSeed = rand() * 100;
    const breach = rand() * Math.PI * 2;                // rim gap direction
    const rCells = Math.max(3, Math.round((r * 1.8) / texel));
    const sigma = r * 0.3;
    for (let dz = -rCells; dz <= rCells; dz += 1) {
      for (let dx = -rCells; dx <= rCells; dx += 1) {
        const ex = dx * cr - dz * sr, ez = (dx * sr + dz * cr) / aspect;
        const dd = Math.hypot(ex, ez) * texel;
        if (dd > r * 1.8) {continue;}
        const u = (c.x + dx) / N, v = (c.z + dz) / N;
        const ang = Math.atan2(ez, ex);
        // Lobate rim: radius wobbles by angle, and a breach sector lets
        // material spill through instead of closing the ring.
        const lobe = noise(ang * 0.7 + lobeSeed, lobeSeed, 4, 3, o.seed ?? 7);
        const wrapAng = ((ang - breach + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
        const breachT = Math.exp(-(wrapAng * wrapAng) / 0.28); // 1 in the breach arc, ~0 elsewhere
        const rimWarp = 1 + warp * (noise(u + 1.7, v + 9.2, 3, 7, o.seed ?? 7) - 0.5) * 2
          + (lobe - 0.5) * 0.55;
        const rW = r * rimWarp;
        const wellT = Math.min(1, Math.max(0, 1 - dd / rW));
        const well = d * wellT * wellT * (3 - 2 * wellT);
        // Rough floor - the crater isn't polished; rubble and slumps stay.
        const rough = (noise(u * 4 + lobeSeed, v * 4, 6, 5, o.seed ?? 7) - 0.5) * d * 0.55 * wellT;
        const ringT = Math.min(1, Math.max(0, 1 - Math.abs(dd - rW) / (sigma * (0.7 + lobe))));
        const ring = rm * ringT * ringT * (3 - 2 * ringT) * (1 - breachT * 0.85);
        const idx = (((c.z + dz) % N + N) % N) * N + (((c.x + dx) % N) + N) % N;
        h[idx] = Math.max(0, Math.min(1, h[idx]! - well + rough + ring));
      }
    }
  }
}

/** Spectral phase scramble - the "nobody can claim the source" verb.
 *  FFT the field, keep every amplitude (relief, slope distribution and
 *  feature-size energy ARE the amplitude spectrum), randomize phases
 *  above `keep` cycles/tile. Squinted, the map reads the same kind of
 *  terrain - same vitals - but the geometry's fingerprint shuffles.
 *  Fields are tile-periodic, so the FFT needs no window. */
/** In-place iterative radix-2 FFT along one line of the field
 *  (off/stride addressing so rows and columns share the walk). */
function fftLine(re: Float64Array, im: Float64Array, M: number, off: number, stride: number, inv: boolean): void {
  for (let i = 0, j = 0; i < M; i += 1) {
    if (j > i) {
      const a = off + i * stride, b = off + j * stride;
      const tr = re[a]!; re[a] = re[b]!; re[b] = tr;
      const ti = im[a]!; im[a] = im[b]!; im[b] = ti;
    }
    for (let m = M >> 1; (j ^= m) < m; m >>= 1) { /* bit-reverse walk */ }
  }
  for (let len = 2; len <= M; len <<= 1) {
    const ang = (inv ? 2 : -2) * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < M; i += len) {
      let cwr = 1, cwi = 0;
      for (let k = 0; k < len / 2; k += 1) {
        const iu = off + (i + k) * stride, iv = off + (i + k + len / 2) * stride;
        const tr = re[iv]! * cwr - im[iv]! * cwi, ti = re[iv]! * cwi + im[iv]! * cwr;
        re[iv] = re[iu]! - tr; im[iv] = im[iu]! - ti;
        re[iu] = re[iu]! + tr; im[iu] = im[iu]! + ti;
        const t = cwr * wr - cwi * wi; cwi = cwr * wi + cwi * wr; cwr = t;
      }
    }
  }
}

/** Randomize the phase of every frequency above `keep` while magnitudes
 *  survive - conjugate pairs stay mirrored so the inverse stays real. */
function scramblePhases(re: Float64Array, im: Float64Array, M: number, keep: number, seed: number): void {
  const rand = mulberry(seed * 9_814_223);
  const idx = (u: number, v: number): number => ((v + M) % M) * M + ((u + M) % M);
  for (let v = 0; v < M; v += 1) {
    for (let u = 0; u < M; u += 1) {
      const i1 = idx(u, v), i2 = idx(-u, -v);
      if (i1 > i2) {continue;}                    // each conjugate pair once
      if (i1 === i2) {continue;}                  // self-paired must stay real
      const su = u > M / 2 ? u - M : u, sv = v > M / 2 ? v - M : v;
      if (Math.hypot(su, sv) < keep) {continue;}  // macro layout survives
      const mag = Math.hypot(re[i1]!, im[i1]!);
      const ph = rand() * Math.PI * 2;
      re[i1] = mag * Math.cos(ph); im[i1] = mag * Math.sin(ph);
      re[i2] = re[i1]!; im[i2] = -im[i1]!;
    }
  }
}

/** Renormalize the inverse-transformed field into 0..1 and write it
 *  back into the height array. */
function writeBackNormalized(h: Float32Array, re: Float64Array, M: number, N: number): void {
  const inv = 1 / (M * M);
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < M * M; i += 1) {
    const v = re[i]! * inv;
    if (v < mn) {mn = v;}
    if (v > mx) {mx = v;}
  }
  const span = mx - mn || 1;
  for (let z = 0; z < M; z += 1) {
    for (let x = 0; x < M; x += 1) { h[z * N + x] = (re[z * M + x]! * inv - mn) / span; }
  }
}

export function scramblePass(h: Float32Array, N: number, keep = 6, seed = 7): void {
  const M = N - (N & 1); // even working size - 512 on the stock 513 grid
  const re = new Float64Array(M * M);
  const im = new Float64Array(M * M);
  for (let z = 0; z < M; z += 1) {
    for (let x = 0; x < M; x += 1) { re[z * M + x] = h[z * N + x]!; }
  }
  for (let z = 0; z < M; z += 1) { fftLine(re, im, M, z * M, 1, false); }
  for (let x = 0; x < M; x += 1) { fftLine(re, im, M, x, M, false); }

  scramblePhases(re, im, M, keep, seed);

  for (let z = 0; z < M; z += 1) { fftLine(re, im, M, z * M, 1, true); }
  for (let x = 0; x < M; x += 1) { fftLine(re, im, M, x, M, true); }
  writeBackNormalized(h, re, M, N);
  // Restore the periodic seam on odd N - wrap row/col mirrors index 0.
  if (N !== M) {
    for (let x = 0; x < N; x += 1) { h[(N - 1) * N + x] = h[x]!; }
    for (let z = 0; z < N; z += 1) { h[z * N + (N - 1)] = h[z * N]!; }
  }
}

/** Full pipeline → the .bin byte layout (u32 w,h + u8 field).
 *  Order: fault displaces the geometry → smooth creeps → stream-power
 *  carves the macro drainage network → droplets gully → glacier polishes
 *  the trunk troughs → talus aprons the cliffs → pads level dead last. */
export function bake(p: GenParams): Uint8Array {
  const N = p.size;
  const h = synthField(p);
  faultPass(h, N, p);
  if (p.smoothIters > 0) { smoothPass(h, N, p.smoothIters); }
  streamPower(h, N, p);
  if (p.droplets > 0) { erode(h, N, p); }
  glacierPass(h, N, p);
  if (p.talus > 0) { talusPass(h, N, p); }
  flatsPass(h, N, p);
  const bytes = new Uint8Array(8 + N * N);
  for (let i = 0; i < N * N; i += 1) { bytes[8 + i] = Math.round(Math.min(1, Math.max(0, h[i]! * p.vscale)) * 255); }
  const dv = new DataView(bytes.buffer);
  dv.setUint32(0, N, true); dv.setUint32(4, N, true);
  return bytes;
}
