/** _pmshot.ts - pixel-mode comparison shots: one yaw per mode.
 *   bun _tools/e2e/_pmshot.ts [map]
 * Writes _tools/e2e/shots/pm<mode>_<map>.png for modes 0(raw) 1(smooth) 2(bayer) 3(atkinson)
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const map = process.argv[2] ?? 'dunes';
const OUT = join(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'shots');

const stack = await upStack();
mkdirSync(OUT, { recursive: true });
for (const mode of [0, 1, 2, 3]) {
  const url = stack.clientUrl(`&room=${map}&bots=0&net=ws&pscale=4&pmode=${mode}&nocreatures`);
  const client = await launchClient(url);
  try {
    await client.waitFor(`t.player && t.player.pos`, 30000);
    await new Promise(r => setTimeout(r, 3000));
    await client.page.evaluate(`(() => {
      const p = window.__test.player;
      const h = window.__test.terrain?.heightAt ? window.__test.terrain.heightAt(0, 0) : 60;
      p.pos.set(0, h + 30, 0); p.vel.set(0, 0, 0);
      p.yaw = 0.6; p.pitch = 0.1;
      p.markTeleport && p.markTeleport();
    })()`);
    await new Promise(r => setTimeout(r, 1500));
    const f = join(OUT, `pm${mode}_${map}.png`);
    await client.page.screenshot({ path: f });
    console.log('wrote', f);
  } finally {
    await closeClient(client);
  }
}
stack.down();
