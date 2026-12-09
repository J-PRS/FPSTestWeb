// Smoothness probe: per-frame rendered-position sampler for own shells.
// Run A networked (?room=smoothtest&bots=2), Run B offline (?solo).
// CDP trusted input - works on locked PC. Rows -> smooth_probe_rows3.json
import { createRequire } from 'node:module';
const require = createRequire('C:/TEMP/_WEB/FPSWebTest/_tools/e2e/browser.ts');
const puppeteer = require('puppeteer-core');
import { writeFileSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const log = (...a: unknown[]): void => console.log(...a);

const SAMPLER = `window.__smoothProbe = [];
window.__smoothKeys = null;
window.__smoothProjCount = 0;
(function(){
  const uids = new WeakMap();
  let nextUid = 1;
  function sample(){
    try {
      const t = window.__test;
      const projs = t && t.world && t.world.projectiles;
      if (projs) {
        const now = performance.now();
        const push = (p, key) => {
          if (!p || typeof p !== 'object') {return;}
          const pos = p.pos || p.position;
          const rend = p.rendered;
          if (pos && typeof pos.x === 'number') {
            if (!uids.has(p)) {uids.set(p, nextUid++);}
            window.__smoothProjCount++;
            window.__smoothProbe.push({
              t: now, uid: uids.get(p),
              id: p.shotId !== undefined && p.shotId !== null ? p.shotId : null,
              x: pos.x, y: pos.y, z: pos.z,
              rx: rend && typeof rend.x === 'number' ? rend.x : null,
              ry: rend && typeof rend.x === 'number' ? rend.y : null,
              rz: rend && typeof rend.x === 'number' ? rend.z : null,
              hasRendered: !!(rend && typeof rend.x === 'number'),
              rox: p.renderOffset ? p.renderOffset.x : null,
              roy: p.renderOffset ? p.renderOffset.y : null,
              roz: p.renderOffset ? p.renderOffset.z : null,
              vx: p.vel ? p.vel.x : null, vy: p.vel ? p.vel.y : null, vz: p.vel ? p.vel.z : null,
              age: p.age, remote: p.isRemote, stuck: p.stuck, dead: p.dead,
              wire: p.wireDriven, boundAt: p.boundAtAge, srvId: p._serverProjectileId,
              exploded: p.exploded,
            });
          }
        };
        const ownReg = t.world && t.world.projectileRegistry && t.world.projectileRegistry.byShotId;
        if (ownReg && typeof ownReg.forEach === 'function') {ownReg.forEach((p) => { if (p && !p.isRemote) {push(p, 'own');} });}
        if (typeof projs.forEach === 'function' && !Array.isArray(projs)) {projs.forEach((p, k) => push(p, k));}
        else if (Array.isArray(projs)) {projs.forEach((p, i) => push(p, i));}
        else {for (const k in projs) {push(projs[k], k);}}
      }
    } catch (e) { /* keep sampling */ }
    requestAnimationFrame(sample);
  }
  requestAnimationFrame(sample);
})();`;

interface RunResult { rows: unknown[]; keys: unknown; projCount: number; url: string }

async function runArm(browser: { newPage: () => Promise<any> }, url: string, label: string): Promise<RunResult> {
  const page = await browser.newPage();
  page.on('pageerror', (e: Error) => log(`[${label} pageerror]`, String(e).slice(0, 200)));
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(
    () => (window as unknown as { __test?: unknown }).__test !== undefined,
    { timeout: 40000 },
  );
  await new Promise((r) => setTimeout(r, 4000));

  // install sampler BEFORE firing
  await page.evaluate(SAMPLER);

  // introspect projectile container shape
  const shape = await page.evaluate(() => {
    const t = (window as unknown as { __test?: { world?: { projectiles?: unknown } } }).__test;
    const p = t?.world?.projectiles;
    return {
      type: p ? (Array.isArray(p) ? 'array' : typeof p) : 'missing',
      isMap: p instanceof Map, isSet: p instanceof Set,
      size: (p as { size?: number })?.size ?? (p as unknown[])?.length,
    };
  });
  log(`[${label}] projectiles shape:`, JSON.stringify(shape));

  // engage pointer lock
  await page.mouse.click(640, 400);
  await new Promise((r) => setTimeout(r, 1200));
  const lockState = await page.evaluate(() => document.pointerLockElement !== null);
  log(`[${label}] pointer lock:`, lockState);

  // pitch up for distance shots (pointer lock: movement deltas)
  for (let i = 0; i < 8; i++) {
    await page.mouse.move(640, 400 - 12);
    await new Promise((r) => setTimeout(r, 40));
  }

  // fire 8 shots spaced 1.5s
  for (let i = 0; i < 8; i++) {
    await page.mouse.down();
    await new Promise((r) => setTimeout(r, 90));
    await page.mouse.up();
    await new Promise((r) => setTimeout(r, 1100));
    // yaw ~20deg right between shots so flights diverge
    for (let j = 0; j < 10; j++) {
      await page.mouse.move(640 + 14, 400);
      await new Promise((r) => setTimeout(r, 30));
    }
  }
  // let last shells complete flights
  await new Promise((r) => setTimeout(r, 7000));

  const harvest = await page.evaluate(() => ({
    rows: (window as unknown as { __smoothProbe: unknown[] }).__smoothProbe,
    keys: (window as unknown as { __smoothKeys: unknown }).__smoothKeys,
    projCount: (window as unknown as { __smoothProjCount: number }).__smoothProjCount,
  }));
  log(`[${label}] rows=${harvest.rows.length} projSamples=${harvest.projCount}`);
  if (harvest.keys) {log(`[${label}] proj keys:`, JSON.stringify(harvest.keys));}
  await page.close();
  return { rows: harvest.rows, keys: harvest.keys, projCount: harvest.projCount, url };
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--use-angle=default', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1280,800', '--no-first-run', '--mute-audio'],
  defaultViewport: { width: 1280, height: 800 },
});

const runA = await runArm(browser, 'http://localhost:5400/?server=play.jprice.app&room=smoothprobe&bots=0', 'A-prod');
const runB = { rows: [], keys: null, projCount: 0, url: 'skipped' };
await browser.close();

writeFileSync('C:/TEMP/_WEB/smooth_probe_rows3.json', JSON.stringify({ runA, runB }, null, 1));
log('DONE rows written');
