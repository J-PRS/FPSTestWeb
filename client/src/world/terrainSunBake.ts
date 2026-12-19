/**
 * terrainSunBake - baked heightfield self-shadowing, Willmott height-map
 * shadows style. The sun is static per map (spec atmosphere.timeOfDay),
 * so terrain-on-terrain occlusion never changes at runtime: bake once at
 * load, pay one texture fetch per fragment forever. This is the only
 * terrain self-shadowing potato tier can afford - no shadow-pass raster,
 * no depth material, no bias tuning.
 *
 * Output texel = the minimum height LIT at that world xz: any fragment
 * whose height exceeds it sees the sun, anything below is occluded by
 * some ridge uphill toward the sun. The fragment compare smoothsteps the
 * difference, which is the free soft penumbra.
 *
 * Kill switch: ?sunshadowbake=0 (uniform stays off, zero runtime cost).
 */

import { HM_WORLD_SCALE, HM_HEIGHT_SCALE, HM_DIVISOR, type Heightfield } from '../../../shared/heightfield.ts';

export interface SunBake {
  /** byte-normalized shadow heights (texel / divisor * scale = meters) */
  bytes: Uint8Array;
  size: number;
  ms: number;
}

// Half-res output is plenty: terrain shadows are landform-scale and the
// bilinear fetch doubles as edge softening. March step mirrors that texel
// footprint - fine detail a step skips is invisible at this resolution.
const OUT_DIV = 2;
const MAX_REACH_M = 420;

export function bakeSunShadows(f: Heightfield, sunDir: { x: number; y: number; z: number }): SunBake | null {
  const t0 = performance.now();
  const N = f.size;
  const out = Math.floor(N / OUT_DIV);
  if (out < 64) {return null;}
  const lenXZ = Math.hypot(sunDir.x, sunDir.z);
  // Sun at/below the horizon lights nothing anyway - the diffuse term
  // is already dead, shadow detail irrelevant.
  if (lenXZ < 1e-4 || sunDir.y < 0.02) {return null;}
  const ws = f.worldScale ?? HM_WORLD_SCALE;
  const hs = HM_HEIGHT_SCALE * (f.heightScale ?? 1);
  const dx = sunDir.x / lenXZ, dz = sunDir.z / lenXZ;
  const tanE = sunDir.y / lenXZ;

  // Field decode in bytes, matching hmField's arithmetic (texel-centre
  // bilinear, wrap) so the bake agrees with the drawn surface.
  const d = f.data;
  const s = f.stride;
  const sampleBytes = (wx: number, wz: number): number => {
    const u = (((wx / ws) % 1) + 1) % 1 * N - 0.5;
    const v = (((wz / ws) % 1) + 1) % 1 * N - 0.5;
    const x0 = ((Math.floor(u) % N) + N) % N;
    const z0 = ((Math.floor(v) % N) + N) % N;
    const x1 = (x0 + 1) % N;
    const z1 = (z0 + 1) % N;
    const fx = u - Math.floor(u);
    const fz = v - Math.floor(v);
    return (
      d[(z0 * N + x0) * s]! * (1 - fx) * (1 - fz) +
      d[(z0 * N + x1) * s]! * fx * (1 - fz) +
      d[(z1 * N + x0) * s]! * (1 - fx) * fz +
      d[(z1 * N + x1) * s]! * fx * fz
    );
  };
  // Highest lit ray altitude anywhere: once the march clears it the texel
  // is provably lit - the early-out is what keeps the bake sub-second.
  let maxByte = 0;
  for (let i = 0; i < N * N; i += 1) {if (d[i * s]! > maxByte) {maxByte = d[i * s]!;}}
  const maxH = (maxByte / HM_DIVISOR) * hs;

  const bytes = new Uint8Array(out * out);
  const step = (ws / out);           // one output texel per step
  const steps = Math.ceil(MAX_REACH_M / step);
  for (let oz = 0; oz < out; oz += 1) {
    for (let ox = 0; ox < out; ox += 1) {
      // Texel centre in the SAME space the frag reads: fract(world / ws),
      // i.e. [0, ws). A -ws/2 origin here shifted every shadow by half a
      // wrap, casting ridges' shadows onto unrelated ground.
      const wx = ((ox + 0.5) / out) * ws;
      const wz = ((oz + 0.5) / out) * ws;
      let shadowH = (sampleBytes(wx, wz) / HM_DIVISOR) * hs;
      const h0 = shadowH;
      for (let i = 1; i <= steps; i += 1) {
        const dist = i * step;
        if (h0 + tanE * dist > maxH) {break;}   // ray above every ridge: lit
        const th = (sampleBytes(wx + dx * dist, wz + dz * dist) / HM_DIVISOR) * hs;
        // occluder height projected back onto this texel along the ray
        const need = th - tanE * dist;
        if (need > shadowH) {shadowH = need;}
      }
      bytes[oz * out + ox] = Math.max(0, Math.min(255, Math.round((shadowH / hs) * HM_DIVISOR)));
    }
  }
  return { bytes, size: out, ms: performance.now() - t0 };
}
