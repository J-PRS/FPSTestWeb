import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5400/?debug&offline&bots=0&mode=dm&map=rimrock&pinweap=50';
const client = await launchClient(url);
try {
  await sleep(12000);
  const raw = await client.page.evaluate(`(() => {
    const t = window.__test;
    return JSON.stringify({
      hasTest: !!t,
      keys: t ? Object.keys(t).slice(0, 25) : null,
      hasPlayer: !!(t && t.player),
      loadout: (t && t.player && t.player.loadout) ? [...t.player.loadout] : null,
      ready: !!window.__ready,
    });
  })()`);
  console.log(raw);
} finally {
  await closeClient(client);
}
