// genwyrd.js - Wyrd: FFA/TDM ski arena, Tribes-style route-first terrain.
// Layout and rules: _docs/2026-12-19_TRIBES_TERRAIN_REFERENCE.md.
//
// Layout (metres, tile centre = origin, tile spans -750..750):
//  - a ski LOOP: radius ~230m +/- 50m, periodic in angle, ~1.4 km of
//    rolling route. Lane valleys run along it (fast downhill lines),
//    berms stand outside each lane (launch lips and sightlines).
//  - a central KNOLL at the origin: the landmark everyone orients on.
//  - 8 SPAWNS evenly spaced on the loop; printed on exit for wyrd.json.
//  - beyond ~480m every route feature fades out: the tile seam sits at
//    +/-750m, so the loop never touches it and the wrap stays C1.
//
// Ground (periodic, the playable background): broad swells, rhythm
// chains, micro chop, belts of busy vs quiet fabric. Near the loop it is
// smoothed so lanes read clean; farther out it roughens.
//
// Wyrd flavour (periodic): plugs (round domes) and sags (closed basins).
//
// Pipeline:
//   bun _tools/mapbake/genwyrd.js maps/wyrd.bin [--size=513] [--seed=13] [--hs=1.5]
//     1. bake the field -> raw bin
//     2. simrock.js mass wasting only (--rocks=0: no craters)
//     3. simwater.py hydraulic erosion (seed 7)
//   heights authored in metres, quantized with the spec's heightScale.

import { writeFileSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const out = args[0];
const opt = {};
for (const a of args.slice(1)) {
  const m = a.match(/^--([\w-]+)=?(.*)$/);
  if (m) { opt[m[1]] = m[2] === '' ? true : m[2]; }
}
if (!out) {
  console.error('usage: genwyrd.js <out.bin> [--size=513] [--seed=13] [--hs=1.5]');
  process.exit(1);
}

const N = Number(opt.size ?? 513);
const SEED = Number(opt.seed ?? 13);
const HS = Number(opt.hs ?? 1.5);
const M_PER_BYTE = (125 * HS) / 255;
const FULL = 255 * M_PER_BYTE;
const TILE = 1500;
const SKIP_SIMS = opt.raw === true || opt.raw === 'true';

// --- tileable value noise --------------------------------------------
// PERIODICITY RULE: cells are integers so lattice indices wrap mod cells.
function lattice(ix, iz, oct) {
  const s = Math.sin(ix * 127.1 + iz * 311.7 + oct * 74.7 + SEED * 19.3) * 43758.5453;
  return s - Math.floor(s);
}
const fade = (t) => t * t * (3 - 2 * t);
function noise(u, v, cells, oct) {
  const x = u * cells, z = v * cells;
  const x0 = ((Math.floor(x) % cells) + cells) % cells, z0 = ((Math.floor(z) % cells) + cells) % cells;
  const x1 = (x0 + 1) % cells, z1 = (z0 + 1) % cells;
  const fx = fade(x - Math.floor(x)), fz = fade(z - Math.floor(z));
  return lattice(x0, z0, oct) * (1 - fx) * (1 - fz) +
    lattice(x1, z0, oct) * fx * (1 - fz) +
    lattice(x0, z1, oct) * (1 - fx) * fz +
    lattice(x1, z1, oct) * fx * fz;
}
function fbmAt(u, v, cells, octs, oct0) {
  let h = 0, amp = 1, tot = 0;
  for (let i = 0; i < octs; i += 1) {
    h += noise(u, v, cells * (2 ** i), oct0 + i) * amp;
    tot += amp; amp *= 0.55;
  }
  return h / tot;
}
// rigid multifractal: ridged octaves, the ski-spine primitive in the doc
function rigidAt(u, v, cells, octs, oct0) {
  let h = 0, amp = 1, tot = 0;
  for (let i = 0; i < octs; i += 1) {
    const n = 1 - Math.abs(2 * noise(u, v, cells * (2 ** i), oct0 + i) - 1);
    h += n * n * amp;
    tot += amp; amp *= 0.5;
  }
  return h / tot;
}
const smoothstep = (a, b, t) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return x * x * (3 - 2 * x); };
const gauss = (d, s) => Math.exp(-(d / s) * (d / s));

// --- the ski loop -------------------------------------------------------
// Radius wobbles with periodic noise on a circle, so the loop is organic
// yet closes on itself. 360 samples is plenty at ~4m spacing.
const LOOP_N = 360;
const loopR = (th) => 240 + 70 * Math.cos(2 * th) + 40 * (fbmAt(0.5 + 0.22 * Math.cos(th), 0.5 + 0.22 * Math.sin(th), 2, 2, 120) - 0.5) * 2;
const loop = [];
for (let i = 0; i < LOOP_N; i += 1) {
  const th = (i / LOOP_N) * 2 * Math.PI;
  const r = loopR(th);
  loop.push([r * Math.cos(th), r * Math.sin(th)]);
}
function loopDist(x, z) {
  let best = Infinity;
  for (let i = 0; i < LOOP_N; i += 1) {
    const dx = x - loop[i][0], dz = z - loop[i][1];
    const d2 = dx * dx + dz * dz;
    if (d2 < best) { best = d2; }
  }
  return Math.sqrt(best);
}

const h = new Float32Array(N * N);
const cellM = TILE / N;

for (let z = 0; z < N; z += 1) {
  for (let x = 0; x < N; x += 1) {
    const u = x / N, v = z / N;
    const X = u * TILE - TILE / 2, Z = v * TILE - TILE / 2;
    const r0 = Math.hypot(X, Z);
    const far = 1 - smoothstep(420, 560, r0); // route features die before the seam

    // Background: periodic, same grammar as before, quieter near the loop.
    const belt = smoothstep(0.3, 0.7, fbmAt(u, v, 2, 2, 50));
    const wu = u + 0.045 * (fbmAt(u, v, 4, 2, 40) - 0.5);
    const wv = v + 0.045 * (fbmAt(u, v, 4, 2, 44) - 0.5);
    const swell = (fbmAt(wu, wv, 8, 3, 0) ** 1.4) * 30 * (0.55 + 0.45 * belt);
    const chain = (fbmAt(wu + 0.31, wv + 0.17, 13, 2, 8) ** 1.3) * 30 * (0.6 + 0.4 * belt);
    const mid = (fbmAt(wu + 0.13, wv + 0.57, 24, 2, 90) - 0.5) * 18;
    const micro = (fbmAt(u, v, 44, 2, 30) - 0.5) * 8;
    const bg = swell + chain + mid + micro;

    // Plugs and sags: periodic wyrd flavour, unchanged primitives.
    const plugT = smoothstep(0.68, 0.88, fbmAt(u, v, 3, 2, 70));
    const sagT = 1 - smoothstep(0.18, 0.38, fbmAt(u, v, 2, 2, 80));

    // Route features, keyed to the loop and the centre knoll.
    const d = loopDist(X, Z);
    const ang = Math.atan2(Z, X);
    const pc = 0.5 + 0.2 * Math.cos(ang), ps = 0.5 + 0.2 * Math.sin(ang);
    const patchA = smoothstep(0.42, 0.6, fbmAt(pc, ps, 2, 2, 130));
    const patchB = smoothstep(0.35, 0.65, fbmAt(pc, ps, 3, 2, 140));
    const lane = gauss(d, 55) * (0.4 + 0.6 * patchB);   // lane depth varies
    const berm = gauss(d - 90, 80) * patchA;             // berms only in patches
    const quiet = 1 - 0.55 * smoothstep(120, 280, d); // smooth near route
    const ridge = (rigidAt(u, v, 3, 2, 60) - 0.4) * 10 * smoothstep(120, 260, d);
    const knoll = 34 * gauss(r0, 110) * (0.8 + 0.2 * rigidAt(u, v, 6, 2, 66));

    const hi = 60
      + bg * quiet
      + far * (-10 * lane + 10 * berm + ridge + knoll)
      + 30 * plugT * plugT
      - 12 * sagT * sagT
      + (fbmAt(wu, wv, 2, 2, 20) - 0.5) * 22 * far;

    h[z * N + x] = hi;
  }
}

function writeBin(path, heights) {
  const bytes = new Uint8Array(8 + N * N);
  for (let i = 0; i < N * N; i += 1) {
    bytes[8 + i] = Math.round(Math.min(1, Math.max(0, heights[i] / FULL)) * 255);
  }
  const dv = new DataView(bytes.buffer);
  dv.setUint32(0, N, true); dv.setUint32(4, N, true);
  writeFileSync(path, bytes);
}

let mn = Infinity, mx = -Infinity;
for (let i = 0; i < N * N; i += 1) {
  if (h[i] < mn) { mn = h[i]; }
  if (h[i] > mx) { mx = h[i]; }
}

// spawns: 8 evenly spaced on the loop, rotated off the axes so no spawn
// sits on the knoll line. Printed for wyrd.json (kept in sync by hand).
const spawns = [];
for (let k = 0; k < 8; k += 1) {
  const th = (k / 8) * 2 * Math.PI + Math.PI / 8;
  const r = loopR(th) * 0.92;
  spawns.push({ x: Math.round(r * Math.cos(th)), z: Math.round(r * Math.sin(th)), r: 34 });
}

if (SKIP_SIMS) {
  writeBin(out, h);
  console.log(`${out}: ${N}x${N} seed ${SEED} hs ${HS} RAW (sims skipped)`);
} else {
  const rawPath = out.replace(/\.bin$/, '.raw.bin');
  const rockPath = out.replace(/\.bin$/, '.rock.bin');
  writeBin(rawPath, h);
  // Sims read a sibling <name>.json for meters-per-texel.
  const sidecar = JSON.stringify({ heightScale: HS, tileSize: TILE });
  writeFileSync(rawPath.replace(/\.bin$/, '.json'), sidecar);
  writeFileSync(rockPath.replace(/\.bin$/, '.json'), sidecar);
  const dir = new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  execFileSync('bun', [`${dir}simrock.js`, rawPath, rockPath, '--rocks=0', '--angleOfRepose=40', '--seed=7'], { stdio: 'inherit' });
  execFileSync('python', [`${dir}simwater.py`, rockPath, out, '--drops=5000', '--smoothBase=0', '--seed=7'], { stdio: 'inherit' });
  for (const f of [rawPath, rockPath]) {
    unlinkSync(f);
    unlinkSync(f.replace(/\.bin$/, '.json'));
  }
  console.log(`${out}: ${N}x${N} seed ${SEED} hs ${HS} + simrock(rocks=0) + simwater(5000)`);
}
console.log(`  raw relief ${mn.toFixed(1)}..${mx.toFixed(1)}m (${FULL.toFixed(0)}m full-scale, cell ${cellM.toFixed(2)}m)`);
console.log(`  spawns ${JSON.stringify(spawns)}`);
