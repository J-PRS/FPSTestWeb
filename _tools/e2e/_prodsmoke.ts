// prodsmoke.ts - validate the DEPLOYED client artifact end-to-end:
// boot anabatic.gg itself (not a local dev build), join a prod room,
// verify player spawns, binary ticks advance, zero page errors.
import { launchClient, closeClient } from './browser.ts';
const url = 'https://anabatic.gg/?server=play.jprice.app&room=prodsmoke&map=broadside&mode=ctf&autopilot=1&bots=6';
const c = await launchClient(url);
const errors: string[] = [];
c.page.on('pageerror', (e: Error) => errors.push(String(e).slice(0, 160)));
try {
  await c.page.waitForFunction('window.__test && window.__test.player', { timeout: 60000 });
  const tick0 = await c.page.evaluate(`window.__test.tick ?? -1`);
  await new Promise((r): void => { setTimeout(r, 45000); });
  const tick1 = await c.page.evaluate(`window.__test.tick ?? -1`);
  const pos = await c.page.evaluate(`JSON.stringify(window.__test.player.pos)`);
  const hp = await c.page.evaluate(`window.__test.player.health ?? -1`);
  console.log(JSON.stringify({
    booted: true, tick0, tick1, tickAdvance: Number(tick1) - Number(tick0),
    pos, hp, pageErrors: errors.length, errSample: errors.slice(0, 3),
  }));
} finally { await closeClient(c); }
