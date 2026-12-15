// Microbenchmark for the maplab glacier polish window. The naive half
// is the pre-separable per-cell scan kept as a parity oracle; the output
// includes a maxDiff self-check so a fast-but-wrong run fails closed.
import { DEFAULTS, drainage, glacierPass, synthField, type GenParams } from '../../client/src/maplab/gen.ts';

const N = Number(process.env.BENCH_N ?? 449);
const RUNS = Number(process.env.BENCH_RUNS ?? 2);
const p: GenParams = { ...DEFAULTS, size: N, seed: 7, glacier: 0.5 };
const base = synthField({ ...DEFAULTS, size: N, seed: 7 });
if (base.length !== N * N) {throw new Error(`bench field length ${base.length}, expected ${N * N}`);}

function naiveLow(src: Float32Array, x: number, z: number, w: number): number {
  let lo = Infinity;
  for (let dz = -w; dz <= w; dz += 1) {
    for (let dx = -w; dx <= w; dx += 1) {
      const v = src[(((z + dz) % N + N) % N) * N + (((x + dx) % N + N) % N)]!;
      if (v < lo) {lo = v;}
    }
  }
  return lo;
}

function naiveGlacier(h: Float32Array): void {
  const { acc } = drainage(h, N);
  let accMax = 1;
  for (const a of acc) {if (a > accMax) {accMax = a;}}
  const src = h.slice();
  for (let z = 0; z < N; z += 1) {
    for (let x = 0; x < N; x += 1) {
      const i = z * N + x;
      const t = (acc[i]! / accMax) ** 0.3;
      if (t < 0.08) {continue;}
      const w = Math.round(2 + t * 7);
      const lo = naiveLow(src, x, z, w);
      h[i] = src[i]! + (lo - src[i]!) * p.glacier * t;
    }
  }
}

function run(fn: (h: Float32Array) => void, source: Float32Array): { ms: number[]; out: Float32Array } {
  const ms: number[] = [];
  let out = source;
  for (let k = 0; k < RUNS; k += 1) {
    const h = source.slice();
    const t0 = performance.now();
    fn(h);
    ms.push(Math.round((performance.now() - t0) * 10) / 10);
    out = h;
  }
  return { ms, out };
}

function diffOf(a: Float32Array, b: Float32Array): number {
  let maxDiff = 0;
  for (let i = 0; i < a.length; i += 1) {maxDiff = Math.max(maxDiff, Math.abs(a[i]! - b[i]!));}
  return maxDiff;
}

const optimizedFn = (h: Float32Array): void => glacierPass(h, N, p);
const naive = run(naiveGlacier, base);
const optimized = run(optimizedFn, base);
const maxDiff = diffOf(naive.out, optimized.out);
if (maxDiff !== 0) {throw new Error(`glacier parity failed: maxDiff=${maxDiff}`);}

// Dense-radius worst case: a flat field makes every cell active at the
// widest window. This is where the adaptive separable layer must win;
// the noisy-field case above is usually direct-scan parity.
const flat = new Float32Array(N * N).fill(0.5);
const denseNaive = run(naiveGlacier, flat);
const denseOptimized = run(optimizedFn, flat);
const denseMaxDiff = diffOf(denseNaive.out, denseOptimized.out);
if (denseMaxDiff !== 0) {throw new Error(`dense glacier parity failed: maxDiff=${denseMaxDiff}`);}
console.log(JSON.stringify({ N, runs: RUNS, naiveMs: naive.ms, optimizedMs: optimized.ms, maxDiff, denseNaiveMs: denseNaive.ms, denseOptimizedMs: denseOptimized.ms, denseMaxDiff }));
