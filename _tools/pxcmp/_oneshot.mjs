import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';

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

const name = process.argv[2] ?? 'sanctuary';
const spec = JSON.parse(readFileSync(`C:/TEMP/_WEB/FPSWebTest/maps/${name}.json`, 'utf8'));
const ter = readFileSync(`C:/TEMP/_WEB/FPSWebTest/maps/${spec.terrain}`);
const hs = spec.heightScale ?? 1;
const a = spec.bases?.alpha, bz = spec.bases?.bravo;
const mode = spec.mode ?? 'ctf';

const exe = 'C:/Users/JPrice/AppData/Local/ms-playwright/chromium-1248/chrome-win64/chrome.exe';
const b = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-gl=angle', '--enable-unsafe-webgpu'] });
const pg = await b.newPage({ viewport: { width: 1280, height: 720 } });
await pg.goto(`http://localhost:5500/quickplay?mode=${mode}&map=${name}&bots=0&name=shotprobe&autojoin=1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
await pg.waitForTimeout(9000);

const dx = bz.x - a.x, dz = bz.z - a.z;
const len = Math.hypot(dx, dz) || 1;
const ux = dx / len, uz = dz / len;
const px = -uz, pz = ux;
const camX = a.x - ux * 90 + px * 45, camZ = a.z - uz * 90 + pz * 45;
const lookX = a.x + ux * 90, lookZ = a.z + uz * 90;
const camG = groundAt(ter, camX, camZ, hs);
const lookG = groundAt(ter, lookX, lookZ, hs);
const frame = {
  x: camX, y: camG + 40, z: camZ,
  lx: lookX, ly: lookG + 2, lz: lookZ,
};
console.log('camG', camG.toFixed(1), 'lookG', lookG.toFixed(1), 'frame y', frame.y.toFixed(1));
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
await pg.screenshot({ path: `C:/TEMP/_verify_${name}.png` });
console.log('url:', pg.url().slice(0, 90));
await b.close();
console.log('done');
