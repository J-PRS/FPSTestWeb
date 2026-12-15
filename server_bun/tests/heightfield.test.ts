import { describe, expect, it } from 'bun:test';

import { hmHeight, hmNormal, hmFingerprint, HM_WORLD_SCALE, HM_HEIGHT_SCALE, HM_DIVISOR, type Heightfield } from '../../shared/heightfield.ts';

const field = (fill: (x: number, z: number) => number, size = 8, stride = 1): Heightfield => {
  const data = new Uint8Array(size * size * stride);
  for (let z = 0; z < size; z += 1) {
    for (let x = 0; x < size; x += 1) {
      data[(z * size + x) * stride] = fill(x, z);
    }
  }
  return { data, size, stride };
};

// World-coord of a field vertex: the sample unwraps u = wx/SCALE*N - 0.5,
// so vertex (x,z) sits at wx = (x + 0.5) * SCALE / N.
const vx = (i: number, N: number) => ((i + 0.5) / N) * HM_WORLD_SCALE;
const height = (v: number) => (v / HM_DIVISOR) * HM_HEIGHT_SCALE;

// Pre-optimization chord oracle: the same cached lattice taps with the
// original modulo-wrap indexing. The shared sampler must stay bit-exact
// against this across seams, negatives, and wrap boundaries.
function legacyField(f: Heightfield, wx: number, wz: number): number {
  const N = f.size;
  const ws = f.worldScale ?? HM_WORLD_SCALE;
  const u = (((wx / ws) % 1) + 1) % 1 * N - 0.5;
  const v = (((wz / ws) % 1) + 1) % 1 * N - 0.5;
  const x0 = ((Math.floor(u) % N) + N) % N;
  const z0 = ((Math.floor(v) % N) + N) % N;
  const x1 = (x0 + 1) % N;
  const z1 = (z0 + 1) % N;
  const fx = u - Math.floor(u);
  const fz = v - Math.floor(v);
  const d = f.data;
  const s = f.stride;
  const h =
    d[(z0 * N + x0) * s]! * (1 - fx) * (1 - fz) +
    d[(z0 * N + x1) * s]! * fx * (1 - fz) +
    d[(z1 * N + x0) * s]! * (1 - fx) * fz +
    d[(z1 * N + x1) * s]! * fx * fz;
  return (h / HM_DIVISOR) * HM_HEIGHT_SCALE * (f.heightScale ?? 1);
}

const legacyTaps = new WeakMap<Heightfield, { span: number; cache: Float64Array }>();

function legacyChord(f: Heightfield, wx: number, wz: number): number {
  const s = 5;
  const ws = f.worldScale ?? HM_WORLD_SCALE;
  const span = ws / s;
  if (!Number.isInteger(span)) {throw new Error('oracle expects an integral chord lattice');}
  let taps = legacyTaps.get(f);
  if (!taps) {
    const cache = new Float64Array(span * span);
    for (let j = 0; j < span; j += 1) {
      for (let i = 0; i < span; i += 1) {
        cache[j * span + i] = legacyField(f, i * s, j * s);
      }
    }
    taps = { span, cache };
    legacyTaps.set(f, taps);
  }
  const x0 = Math.floor(wx / s) * s, z0 = Math.floor(wz / s) * s;
  const xi0 = (((x0 / s) % span) + span) % span, zi0 = (((z0 / s) % span) + span) % span;
  const xi1 = (xi0 + 1) % span, zi1 = (zi0 + 1) % span;
  const b0 = zi0 * span, b1 = zi1 * span;
  const h00 = taps.cache[b0 + xi0]!, h10 = taps.cache[b0 + xi1]!;
  const h01 = taps.cache[b1 + xi0]!, h11 = taps.cache[b1 + xi1]!;
  const tx = (wx - x0) / s, tz = (wz - z0) / s;
  return tx + tz <= 1
    ? h00 + (h10 - h00) * tx + (h01 - h00) * tz
    : h11 + (h10 - h11) * (1 - tz) + (h01 - h11) * (1 - tx);
}

describe('hmHeight', () => {
  it('constant field is constant everywhere', () => {
    const f = field(() => 100);
    expect(hmHeight(f, 123, -456)).toBeCloseTo(height(100), 5);
  });

  it('samples vertex-exact at vertex centers', () => {
    const f = field((x, z) => x + z * 8);
    expect(hmHeight(f, vx(3, 8), vx(2, 8))).toBeCloseTo(height(3 + 2 * 8), 3);
  });

  it('bilinear midpoint between two vertices', () => {
    const f = field((x) => x * 10);
    const mid = hmHeight(f, (vx(0, 8) + vx(1, 8)) / 2, vx(0, 8));
    expect(mid).toBeCloseTo((height(0) + height(10)) / 2, 3);
  });

  it('wraps toroidally - ±one world period samples identically', () => {
    const f = field((x, z) => x * 10 + z);
    for (const [wx, wz] of [[vx(3, 8), vx(2, 8)], [vx(7, 8), vx(0, 8)], [40, -70]] as [number, number][]) {
      const h = hmHeight(f, wx, wz);
      expect(hmHeight(f, wx + HM_WORLD_SCALE, wz)).toBeCloseTo(h, 5);
      expect(hmHeight(f, wx, wz + HM_WORLD_SCALE)).toBeCloseTo(h, 5);
      expect(hmHeight(f, wx - HM_WORLD_SCALE, wz - 2 * HM_WORLD_SCALE)).toBeCloseTo(h, 5);
    }
  });

  it('matches the legacy chord oracle bit-for-bit across lattice seams and wraps', () => {
    let seed = 123_456_789;
    const rand = (): number => {
      seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
      return seed / 4_294_967_296;
    };
    const f = field(() => Math.floor(rand() * 256));
    const fixed = [0, 2.5, 5, 7.5, HM_WORLD_SCALE - 2.5, HM_WORLD_SCALE, HM_WORLD_SCALE + 2.5, -2.5, -5, -HM_WORLD_SCALE + 2.5, -HM_WORLD_SCALE];
    const samples: [number, number][] = [];
    for (const x of fixed) {for (const z of fixed) {samples.push([x, z]);}}
    for (let i = 0; i < 256; i += 1) {
      samples.push([(rand() * 4 - 2) * HM_WORLD_SCALE + rand() * 5, (rand() * 4 - 2) * HM_WORLD_SCALE + rand() * 5]);
    }
    for (const [x, z] of samples) {
      expect(hmHeight(f, x, z), `${x},${z}`).toBe(legacyChord(f, x, z));
    }
  });
});

describe('hmNormal', () => {
  it('flat field points straight up', () => {
    const n = { x: 0, y: 0, z: 0 };
    hmNormal(field(() => 42), 100, 100, n);
    expect(n.y).toBeCloseTo(1, 5);
  });

  it('slope along +x tilts the normal toward -x', () => {
    // vertex value ramps with x - world height rises along +x.
    const n = { x: 0, y: 0, z: 0 };
    hmNormal(field((x) => x * 20), vx(4, 8), vx(4, 8), n);
    expect(n.x).toBeLessThan(0);
    expect(n.y).toBeGreaterThan(0);
    expect(Math.abs(Math.hypot(n.x, n.y, n.z) - 1)).toBeLessThan(1e-5);
  });
});

describe('hmFingerprint', () => {
  it('same field → same fingerprint; different data → different', () => {
    const a = field((x, z) => x + z);
    const b = field((x, z) => x + z);
    const c = field(() => 7);
    expect(hmFingerprint(a)).toBe(hmFingerprint(b));
    expect(hmFingerprint(a)).not.toBe(hmFingerprint(c));
  });

  it('includes size - same data at different resolution differs', () => {
    const small = field(() => 5, 8);
    const big = field(() => 5, 16);
    expect(hmFingerprint(small)).not.toBe(hmFingerprint(big));
    expect(hmFingerprint(small)).toMatch(/^8:/);
  });
});
