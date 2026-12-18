/**
 * _skycmp.ts - rimrock vantage shot with a chosen sky implementation.
 *   bun _tools/e2e/_skycmp.ts <sky=vol|atmo> <outname> [pitch] [yaw] [extraurl]
 * Writes _tools/e2e/shots/<outname>.png
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const sky = process.argv[2] ?? 'vol';
const outName = process.argv[3] ?? 'skycmp';
const pitch = Number(process.argv[4] ?? 0.35);
const yaw = Number(process.argv[5] ?? 0.6);
const extra = process.argv[6] ?? '';
const OUT = join(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'shots');

const stack = await upStack();
const client = await launchClient(stack.clientUrl(`&map=rimrock&bots=0&sky=${sky}${extra}`));
try {
  await client.waitFor(`t.player && t.player.pos`, 30000);
  await new Promise(r => setTimeout(r, 9000));
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    const h = window.__test.terrain?.heightAt ? window.__test.terrain.heightAt(30, 30) : 60;
    p.pos.set(30, h + 40, 30);
    p.vel.set(0, 0, 0);
    p.yaw = ${yaw}; p.pitch = ${pitch};
    p.syncMovement && p.syncMovement();
    p.markTeleport && p.markTeleport();
  })()`);
  await new Promise(r => setTimeout(r, 8000));
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, `${outName}.png`);
  await client.page.screenshot({ path: file });
  console.log('wrote', file);
} finally {
  await closeClient(client);
  stack.down();
}
