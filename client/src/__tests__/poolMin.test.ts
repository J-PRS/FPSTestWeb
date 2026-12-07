import { describe, it, expect } from 'vitest';
import { poolMinAxis } from '../world/heightmap.js';

type Buf = Uint8ClampedArray | Uint8Array;

// The original O(N*r) implementation, kept verbatim as the reference.
function naive(inp: Buf, inChan: number, out: Buf, outChan: number, r: number, horiz: boolean, N: number): void {
  for (let z = 0; z < N; z += 1) {
    const row = z * N;
    for (let x = 0; x < N; x += 1) {
      let m = 255;
      for (let d = -r; d <= r; d += 1) {
        const i = horiz ? row + ((x + d) % N + N) % N : (((z + d) % N + N) % N) * N + x;
        const v = inp[horiz ? i * 4 + inChan : i]!;
        if (v < m) { m = v; }
      }
      out[horiz ? row + x : (row + x) * 4 + outChan] = m;
    }
  }
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return (): number => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

describe('poolMinAxis', (): void => {
  it('is bit-identical to the naive window scan', (): void => {
    const rnd = lcg(12345);
    for (const N of [1, 2, 3, 8, 16, 33]) {
      for (const r of [0, 1, 2, 3, N - 1, N, N + 2].filter((v): boolean => v >= 0)) {
        const rgba = new Uint8ClampedArray(N * N * 4);
        for (let i = 0; i < rgba.length; i += 1) { rgba[i] = Math.floor(rnd() * 256); }
        const flat = new Uint8Array(N * N);
        for (let i = 0; i < flat.length; i += 1) { flat[i] = Math.floor(rnd() * 256); }
        // horiz: RGBA in -> flat out
        const hRef = new Uint8Array(N * N), hGot = new Uint8Array(N * N);
        naive(rgba, 2, hRef, 0, r, true, N);
        poolMinAxis(rgba, 2, hGot, 0, r, true, N);
        expect(Array.from(hGot)).toEqual(Array.from(hRef));
        // vert: flat in -> RGBA out
        const vRef = new Uint8ClampedArray(N * N * 4), vGot = new Uint8ClampedArray(N * N * 4);
        naive(flat, 0, vRef, 1, r, false, N);
        poolMinAxis(flat, 0, vGot, 1, r, false, N);
        expect(Array.from(vGot)).toEqual(Array.from(vRef));
      }
    }
  });
});
