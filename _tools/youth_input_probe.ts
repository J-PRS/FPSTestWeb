// Youth-input probe: drive real (trusted, CDP-injected) mouse input at the
// bombard, verify firing is normal, harvest echoYouth. Works on locked PCs.
import { createRequire } from 'node:module';
const require = createRequire('C:/TEMP/_WEB/FPSWebTest/_tools/e2e/browser.ts');
const puppeteer = require('puppeteer-core');
import { writeFileSync, mkdirSync } from 'node:fs';

const ROOT = `C:/TEMP/_WEB/youth_input_${new Date().toISOString().replace(/[:.]/g, '-')}`;
mkdirSync(ROOT, { recursive: true });
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const log = (...a: unknown[]): void => console.log(...a);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    '--use-angle=default', '--enable-gpu', '--ignore-gpu-blocklist',
    '--window-size=1280,800', '--no-first-run', '--mute-audio',
  ],
  defaultViewport: { width: 1280, height: 800 },
});
const page = await browser.newPage();
page.on('console', (m: { type: () => string; text: () => string }) => {
  const t = m.text();
  if (/error|Error|uncaught/i.test(t) && !/GLITCH|parity-dmg/.test(t)) {log('[console.error]', t.slice(0, 200));}
});
page.on('pageerror', (e: Error) => log('[pageerror]', String(e).slice(0, 300)));

await page.goto('http://localhost:5400/?room=youthtest&bots=4', { waitUntil: 'domcontentloaded', timeout: 30000 });
log('navigated');

// Wait for spawn-in: __test with a live player.
await page.waitForFunction(
  () => (window as unknown as { __test?: { player?: { hp?: number }; connected?: boolean } }).__test !== undefined,
  { timeout: 40000 },
);
await new Promise((r) => setTimeout(r, 4000));
const st0 = await page.evaluate(() => {
  const t = (window as unknown as { __test?: Record<string, unknown> }).__test ?? {};
  return { keys: Object.keys(t).slice(0, 30), connected: t.connected, hp: (t.player as { hp?: number })?.hp };
});
log('test keys:', JSON.stringify(st0).slice(0, 300));
await page.screenshot({ path: `${ROOT}/spawn.png` });

// Engage pointer lock with a real click at viewport center.
await page.mouse.click(640, 400);
await new Promise((r) => setTimeout(r, 1200));
const lockState = await page.evaluate(() => ({
  locked: document.pointerLockElement !== null,
  paused: (window as unknown as { __test?: { paused?: boolean } }).__test?.paused,
}));
log('pointer lock after click:', JSON.stringify(lockState));
await page.screenshot({ path: `${ROOT}/afterclick.png` });

// Fire ~18 shots spaced ~1.1s apart. Screenshot right after several shots
// to inspect shell birth visually.
const youthSeries: unknown[] = [];
for (let i = 0; i < 18; i++) {
  await page.mouse.down();
  await new Promise((r) => setTimeout(r, 90));
  await page.mouse.up();
  if (i < 4) {
    await new Promise((r) => setTimeout(r, 120));
    await page.screenshot({ path: `${ROOT}/shot${i}.png` });
  }
  if (i % 6 === 5) {
    const y = await page.evaluate(async () => {
      const dump = (window as unknown as { __parityDump?: () => Promise<string[]> }).__parityDump;
      if (!dump) {return { noDump: true };}
      const lines = await dump();
      return { hitvis: lines.find((l) => l.includes('hitvis:')) ?? 'no hitvis line' };
    });
    youthSeries.push(y);
    log(`hitvis at shot ${i + 1}:`, JSON.stringify(y).slice(0, 300));
  }
  await new Promise((r) => setTimeout(r, 1000));
}

// Final harvest: echoYouth + parity counters + hitvis presence.
const final = await page.evaluate(async () => {
  const w = window as unknown as { __test?: Record<string, unknown>; __hitvis?: unknown; __parityDump?: () => Promise<string[]> };
  const p = (w.__test?.parity ?? {}) as Record<string, unknown>;
  const lines = w.__parityDump ? await w.__parityDump() : [];
  return {
    hitvisLine: lines.find((l) => l.includes('hitvis:')) ?? null,
    spliceLine: lines.find((l) => l.includes('bind-splice')) ?? null,
    parityKeys: Object.keys(p).slice(0, 40),
    echoesStamped: p.echoesStamped, echoesConfirmed: p.echoesConfirmed,
    hitvisPainted: p.hitvisPainted, hitvisPhantom: p.hitvisPhantom,
    hitvisPresent: w.__hitvis !== undefined,
  };
});
log('FINAL', JSON.stringify(final).slice(0, 800));
writeFileSync(`${ROOT}/result.json`, JSON.stringify({ final, youthSeries }, null, 1));
await page.screenshot({ path: `${ROOT}/final.png` });
await browser.close();
log('ROOT', ROOT);
