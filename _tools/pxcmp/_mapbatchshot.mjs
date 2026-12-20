// Batch vibe-shot pass over every playable map spec. One verification-
// proven pipeline per map: native quickplay join (mode+map mint in one
// flow), offline heightfield ground truth for camera heights, photoCam
// whole-frame override, HUD scrub, 5s terrain settle. Wrong-map joins
// are impossible by construction - the quickjoin flow IS the join.
import { chromium } from 'playwright-core';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const OUT = 'C:/TEMP/mapshots';
const HM_WORLD_SCALE = 1500, HM_HEIGHT_SCALE = 125, HM_DIVISOR = 255;
const groundAt = (buf, x, z, heightScale = 1) => {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const N = view.getUint32(0, true);
  const d = buf.subarray(8);
  const u = (((x / HM_WORLD_SCALE) % 1) + 1) % 1 * N - 0.5;
  const v = (((z / HM_WORLD_SCALE) % 1) + 1) % 1 * N - 0.5;
  const x0 = ((Math.floor(u) % N) + N) % N, z0 = ((Math.floor(v) % N) + N) % N;
  const x1 = (x0 + 1) % N, z1 = (z0 + 1) % N;
  const fx = u - Math.floor(u), fz = v - Math.floor(v);
  const h = d[z0 * N + x0] * (1 - fx) * (1 - fz) + d[z0 * N + x1] * fx * (1 - fz) + d[z1 * N + x0] * (1 - fx) * fz + d[z1 * N + x1] * fx * fz;
  return (h / HM_DIVISOR) * HM_HEIGHT_SCALE * heightScale;
};

const specs = readdirSync('C:/TEMP/_WEB/FPSWebTest/maps')
  .filter((f) => f.endsWith('.json') && existsSync(`C:/TEMP/_WEB/FPSWebTest/maps/${f.replace(/\.json$/, '')}.json`))
  .map((f) => f.replace(/\.json$/, ''))
  .filter((n) => {
    try {
      const s = JSON.parse(readFileSync(`C:/TEMP/_WEB/FPSWebTest/maps/${n}.json`, 'utf8'));
      return s.terrain && (s.bases?.alpha || s.spawns?.length || s.arena);
    } catch { return false; }
  });
const shardI = Number(process.argv[2] ?? 0), shardN = Number(process.argv[3] ?? 1);
const sharded = specs.filter((_, i) => i % shardN === shardI);
console.log('specs', specs.length, 'shard', shardI, '/', shardN, '->', sharded.length);
specs.length = 0; specs.push(...sharded);

const exe = 'C:/Users/JPrice/AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe';
const b = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--enable-unsafe-webgpu'] });
const pg = await b.newPage({ viewport: { width: 1280, height: 720 } });
let ok = 0, n = 0;
for (const name of specs) {
  n += 1;
  if (existsSync(`${OUT}/${name}.png`)) { ok += 1; console.log('skip-have', name); continue; }
  try {
    const spec = JSON.parse(readFileSync(`C:/TEMP/_WEB/FPSWebTest/maps/${name}.json`, 'utf8'));
    const ter = readFileSync(`C:/TEMP/_WEB/FPSWebTest/maps/${spec.terrain}`);
    const hs = spec.heightScale ?? 1;
    const mode = (spec.modes?.[0] ?? spec.mode) || 'ctf';
    // Framing anchor: alpha base for ctf-ish, first spawn or arena center otherwise.
    let ax, az, bx, bz;
    if (spec.bases?.alpha && spec.bases?.bravo) {
      ax = spec.bases.alpha.x; az = spec.bases.alpha.z;
      bx = spec.bases.bravo.x; bz = spec.bases.bravo.z;
    } else if (spec.arena) {
      ax = spec.arena.x - 100; az = spec.arena.z - 100; bx = spec.arena.x + 100; bz = spec.arena.z + 100;
    } else {
      ax = spec.spawns[0].x; az = spec.spawns[0].z; bx = ax + 150; bz = az + 150;
    }
    await pg.goto(`http://localhost:5500/quickplay?mode=${encodeURIComponent(mode)}&map=${encodeURIComponent(name)}&bots=0&name=shotprobe&autojoin=1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await pg.waitForTimeout(9000);
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len, uz = dz / len;
    const px = -uz, pz = ux;
    const camX = ax - ux * 70 + px * 35, camZ = az - uz * 70 + pz * 35;
    const lookX = ax + ux * 70, lookZ = az + uz * 70;
    const camG = groundAt(ter, camX, camZ, hs);
    const lookG = groundAt(ter, lookX, lookZ, hs);
    const frame = { x: camX, y: camG + 40, z: camZ, lx: lookX, ly: lookG + 4, lz: lookZ };
    await pg.evaluate((f) => {
      window.__photoCam = f;
      let big = null;
      for (const c of document.querySelectorAll('canvas')) { if (!big || c.width * c.height > big.width * big.height) { big = c; } }
      const keep = new Set();
      for (let el = big; el; el = el.parentElement) { keep.add(el); }
      for (const el of document.body.children) { if (!keep.has(el)) { el.style.display = 'none'; } }
      for (const c of document.querySelectorAll('canvas')) { if (c !== big) { c.style.display = 'none'; } }
    }, frame);
    await pg.waitForTimeout(5000);
    await pg.screenshot({ path: `${OUT}/${name}.png` });
    ok += 1;
    console.log('ok', name);
  } catch (e) {
    console.log('FAIL', name, String(e).slice(0, 90));
  }
}
await b.close();
console.log('done', ok, '/', n);
