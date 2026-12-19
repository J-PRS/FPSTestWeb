/** _menucheck.ts - measure kit row A geometry on the live preview:
 *  sidearm/belt/melee/pack must share one row (same top y). */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://localhost:5500/?debug&room=menucheck&map=lagoon&bots=0&net=ws');
try {
  await client.page.setViewport({ width: 1600, height: 900 });
  await client.waitFor(`t.player && t.player.model && t.player.model.object3D`, 60000);
  await sleep(2500);
  await client.page.keyboard.press('Escape');
  await sleep(900);
  const rows = await client.test<unknown>(`(() => {
    const caps = [...document.querySelectorAll('#loadout-bar .lo-cap')];
    return caps.map((c) => ({ t: c.textContent, y: Math.round(c.getBoundingClientRect().top), x: Math.round(c.getBoundingClientRect().left) }));
  })()`).catch((e) => `err ${e}`);
  console.log('layout:', JSON.stringify(rows));
} finally {
  await closeClient(client);
}
