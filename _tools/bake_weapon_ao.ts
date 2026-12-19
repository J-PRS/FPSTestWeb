// bake_weapon_ao.ts - ship prebaked weapon AO.
//
// Loads /weapondump.html headless (the live bake runs for real per weapon),
// pulls the serialized bake from the page and writes
// client/public/weapons/w<wt>_ao.bin (gzipped JSON). The runtime applies it
// in weaponBakeCache.ts and falls back to the live bake when missing.
//
//   bun _tools/bake_weapon_ao.ts
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { spawn } from 'bun';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = Number(process.env.WEAPONDUMP_PORT ?? 5457);
// superseded by bake_weapon_ao_headless.mjs (pure node, no browser) - use that.
// Output home is the vite asset graph so bins build content-hashed.
const OUT = join(import.meta.dir, '..', 'client', 'src', 'assets', 'weapons');

const vite = spawn([process.platform === 'win32' ? 'npx.cmd' : 'npx', 'vite', '--port', String(PORT), '--strictPort'],
  { cwd: join(import.meta.dir, '..', 'client'), stdout: 'ignore', stderr: 'ignore' });
try {
  let up = false;
  for (let i = 0; i < 100 && !up; i += 1) {
    try { up = (await fetch(`http://localhost:${PORT}/`)).ok; } catch { /* not up yet */ }
    if (!up) { await new Promise((r): void => { setTimeout(r, 300); }); }
  }
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--no-sandbox', '--mute-audio'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e: Error): void => console.log('[pageerror]', e.message));
  await page.goto(`http://localhost:${PORT}/weapondump.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction('window.__ready === true', { timeout: 60000 });
  const ids = await page.evaluate(() => window.__weaponIds()) as number[];
  mkdirSync(OUT, { recursive: true });
  let total = 0;
  for (const wt of ids) {
    const dump = await page.evaluate((w: number) => window.__dump(w), wt);
    const raw = Buffer.from(JSON.stringify(dump));
    const gz = gzipSync(raw, { level: 9 });
    writeFileSync(join(OUT, `w${wt}_ao.bin`), gz);
    total += gz.byteLength;
    console.log(`w${wt}_ao.bin ${(gz.byteLength / 1024).toFixed(1)}KB (raw ${(raw.byteLength / 1024).toFixed(1)}KB)`);
  }
  console.log(`wrote ${ids.length} files, ${(total / 1024 / 1024).toFixed(2)}MB total`);
  await browser.close();
} finally {
  vite.kill();
}
process.exit(0);
