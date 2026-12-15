// maplab flow-field hydrology: priority-flood drainage routing, stream
// incision, and accumulation-driven glacier polish. Split from gen.ts so
// the field synthesizer stays under the file-size ceiling; behavior is
// unchanged and gen.ts re-exports the public verbs for existing callers.
import type { GenParams } from './gen.js';

// Flat module constants: an array tuple literal inside a cell loop allocates
// eight fresh arrays per visited cell, which dominates the flood scans.
export const DIRS4 = [1, 0, -1, 0, 0, 1, 0, -1] as const;
export const DIRS8 = [1, 0, -1, 0, 0, 1, 0, -1, 1, 1, 1, -1, -1, 1, -1, -1] as const;
const SQRT2 = Math.sqrt(2);
const DIRS8DIST = [1, 1, 1, 1, SQRT2, SQRT2, SQRT2, SQRT2] as const;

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
export interface FloodFill { f: Float32Array; order: Int32Array }

export function priorityFlood(h: Float32Array, N: number): FloodFill {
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
