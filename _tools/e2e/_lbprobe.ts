import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5400/?debug&offline&bots=0&mode=dm&map=crossfire&autopilot=1&pinweap=29';
const client = await launchClient(url);
const ev = (js: string) => client.page.evaluate(js).catch((e) => 'ERR ' + String(e).slice(0, 120));
try {
  await client.waitFor(`window.__test && window.__test.player && window.__botpilot`, 40000);
  await sleep(6000);
  console.log('pilot:', await ev(`typeof window.__botpilot`));
  console.log('state:', await ev(`JSON.stringify({
    dead: window.__test.player.isDead, hp: window.__test.player.hp,
    pos: [window.__test.player.pos.x, window.__test.player.pos.y, window.__test.player.pos.z].map(Math.round),
    input: typeof window.__test.player.input,
    armory: typeof window.__test.player.armory,
    actWid: window.__test.player.armory?.activeWid,
    held: window.__test.player.armory?.heldWid ?? window.__test.player.heldWid,
    slots: window.__test.player.armory?.slots ? Array.from(window.__test.player.armory.slots) : 'n/a',
  })`));
  await client.page.screenshot({ path: 'C:/TEMP/_WEB/FPSWebTest/_scratch/lbroll/probe.png' });
} finally { await closeClient(client); }
console.log('done');
