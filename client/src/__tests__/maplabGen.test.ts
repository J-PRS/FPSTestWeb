import { describe, expect, it } from 'vitest';
import { boxMinimaWrap, DEFAULTS, drainage, glacierPass, type GenParams } from '../maplab/gen.js';

function field(N: number, seed = 11): Float32Array {
  const h = new Float32Array(N * N);
  let s = seed >>> 0;
  for (let i = 0; i < h.length; i += 1) {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    // The tiny index ramp makes the global minimum unique - the drainage
    // contract under test names one terminal cell.
    h[i] = s / 0x1_00_00_00_00 + i * 1e-9;
  }
  return h;
}

function naiveBoxMin(src: Float32Array, N: number, x: number, z: number, r: number): number {
  let lo = Infinity;
  for (let dz = -r; dz <= r; dz += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      const v = src[(((z + dz) % N + N) % N) * N + (((x + dx) % N + N) % N)]!;
      if (v < lo) {lo = v;}
    }
  }
  return lo;
}

function naiveGlacierPass(h: Float32Array, N: number, glacier: number): void {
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
      const lo = naiveBoxMin(src, N, x, z, w);
      h[i] = src[i]! + (lo - src[i]!) * glacier * t;
    }
  }
}

describe('maplab gen drainage', (): void => {
  it('routes every cell to the unique global minimum on the torus', (): void => {
    for (const N of [17, 31]) {
      const h = field(N);
      let min = Infinity, mini = -1;
      for (let i = 0; i < h.length; i += 1) {
        if (h[i]! < min) {min = h[i]!; mini = i;}
      }
      const d = drainage(h, N);
      const terminals = new Set<number>();
      for (let start = 0; start < h.length; start += 1) {
        expect(Number.isFinite(d.acc[start]!)).toBe(true);
        let at = start;
        const seen = new Set<number>();
        for (;;) {
          expect(seen.has(at)).toBe(false);
          seen.add(at);
          const r = d.rec[at]!;
          expect(r).toBeGreaterThanOrEqual(-1);
          expect(r).toBeLessThan(h.length);
          if (r < 0) {terminals.add(at); break;}
          at = r;
        }
      }
      expect([...terminals]).toEqual([mini]);
    }
  });
});

describe('maplab box minima', (): void => {
  it('matches the naive wrapped square window exactly', (): void => {
    for (const [N, radii] of [[9, [1, 2, 4]], [17, [1, 2, 5]], [32, [1, 3, 9]]] as const) {
      const h = field(N, 29);
      for (const r of radii) {
        const got = boxMinimaWrap(h, N, r);
        for (let z = 0; z < N; z += 1) {
          for (let x = 0; x < N; x += 1) {
            expect(got[z * N + x]).toBe(naiveBoxMin(h, N, x, z, r));
          }
        }
      }
    }
  });

  it('glacierPass matches the naive per-cell window implementation exactly', (): void => {
    const N = 33;
    const src0 = field(N, 47);
    const p: GenParams = { ...DEFAULTS, size: N, glacier: 0.5 };
    const optimized = src0.slice();
    glacierPass(optimized, N, p);

    const reference = src0.slice();
    naiveGlacierPass(reference, N, p.glacier);
    expect([...optimized]).toEqual([...reference]);
  });

  it('keeps exact parity when dense radii choose whole-field min layers', (): void => {
    const N = 33;
    const p: GenParams = { ...DEFAULTS, size: N, glacier: 0.5 };
    const optimized = new Float32Array(N * N).fill(0.5);
    glacierPass(optimized, N, p);
    const reference = new Float32Array(N * N).fill(0.5);
    naiveGlacierPass(reference, N, p.glacier);
    expect([...optimized]).toEqual([...reference]);
  });
});
