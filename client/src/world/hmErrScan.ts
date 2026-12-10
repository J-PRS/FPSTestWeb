/** Pure CDLOD node-error scan - no module state, so the same arithmetic
 *  can run in a worker (initial pack, ~250ms of math off the main thread)
 *  or synchronously (test/small-rect fallback). Byte-domain throughout:
 *  deviation is stored as bytes and scaled to meters at query time. */

/** Byte-domain bilinear read of the exact field at world (wx,wz) - same
 *  texel-center alignment as sampleHeightmap, raw 0-255 bytes. Wraps. */
export function byteAtWorld(src: Uint8ClampedArray, N: number, ws: number, wx: number, wz: number): number {
  const u = ((((wx / ws) % 1) + 1) % 1) * N - 0.5;
  const v = ((((wz / ws) % 1) + 1) % 1) * N - 0.5;
  const x0 = ((Math.floor(u) % N) + N) % N;
  const z0 = ((Math.floor(v) % N) + N) % N;
  const x1 = (x0 + 1) % N;
  const z1 = (z0 + 1) % N;
  const fx = u - Math.floor(u);
  const fz = v - Math.floor(v);
  return src[(z0 * N + x0) * 4]! * (1 - fx) * (1 - fz) +
    src[(z0 * N + x1) * 4]! * fx * (1 - fz) +
    src[(z1 * N + x0) * 4]! * (1 - fx) * fz +
    src[(z1 * N + x1) * 4]! * fx * fz;
}

/** Level-lattice chord at spacing s, byte domain - mirrors the collider's
 *  two-triangle split so the measured deviation is against the same
 *  surface physics uses. */
function chordByteAtWorld(src: Uint8ClampedArray, N: number, ws: number, s: number, wx: number, wz: number): number {
  const x0 = Math.floor(wx / s) * s;
  const z0 = Math.floor(wz / s) * s;
  const h00 = byteAtWorld(src, N, ws, x0, z0);
  const h10 = byteAtWorld(src, N, ws, x0 + s, z0);
  const h01 = byteAtWorld(src, N, ws, x0, z0 + s);
  const h11 = byteAtWorld(src, N, ws, x0 + s, z0 + s);
  const tx = (wx - x0) / s;
  const tz = (wz - z0) / s;
  return tx + tz <= 1
    ? h00 + (h10 - h00) * tx + (h01 - h00) * tz
    : h11 + (h10 - h11) * (1 - tz) + (h01 - h11) * (1 - tx);
}

/** Measured max |exact - chord| deviation (bytes) over one node,
 *  probed at stride s/2 - the sites refinement actually corrects. */
export function nodeErrMeasured(src: Uint8ClampedArray, N: number, ws: number, divs: number, nx: number, nz: number, extent: number, s: number): number {
  const half = s / 2;
  const steps = divs * 2; // probes per node side, inclusive below
  const wx0 = -ws / 2 + nx * extent;
  const wz0 = -ws / 2 + nz * extent;
  let dev = 0;
  for (let pz = 0; pz <= steps; pz += 1) {
    for (let px = 0; px <= steps; px += 1) {
      const wx = wx0 + px * half;
      const wz = wz0 + pz * half;
      const d = Math.abs(byteAtWorld(src, N, ws, wx, wz) - chordByteAtWorld(src, N, ws, s, wx, wz));
      if (d > dev) {dev = d;}
    }
  }
  return Math.min(255, Math.ceil(dev));
}

/** Full-field scan: returns one byte array per level (level 0 stays
 *  zero - it IS the collider chord, exact by construction), plus the
 *  per-level cols/texels metadata. Mirrors the packing loop that used
 *  to run inline in heightmap's packLodNodeErr. */
export function scanNodeErrors(src: Uint8ClampedArray, N: number, ws: number, spacings: number[], divs: number): { errs: Uint8Array[]; cols: number[]; texels: number[] } {
  const texel = ws / N;
  const errs: Uint8Array[] = [];
  const cols: number[] = [];
  const texels: number[] = [];
  for (let lod = 0; lod < spacings.length; lod += 1) {
    const s = spacings[lod]!;
    const extent = s * divs;
    const nt = Math.max(1, Math.round(extent / texel));
    const c = Math.ceil(N / nt);
    const arr = new Uint8Array(c * c);
    if (lod > 0 && s >= 10) {
      for (let nz = 0; nz < c; nz += 1) {
        for (let nx = 0; nx < c; nx += 1) {
          arr[nz * c + nx] = nodeErrMeasured(src, N, ws, divs, nx, nz, extent, s);
        }
      }
    }
    errs.push(arr);
    cols.push(c);
    texels.push(nt);
  }
  return { errs, cols, texels };
}
