/** _invpoke.ts - does the live server scan AT ALL post-restart?
 *  Throw down, stand on it, then we check invdbg.log externally. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=invpoke&bots=0&mode=headhunt&map=rimrock&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.beltCharges = 5;
    p.pitch = -1.45;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation' && !i.dead && i.serverId !== undefined)`, 12000).catch(() => {});
  // stand still on it for 6s - scan lines should appear once/sec
  await sleep(6000);
  const st = await client.page.evaluate(`(() => {
    const it = (window.__test.entities.deployables.items ?? []).find((i) => i.kind === 'invstation');
    const p = window.__test.player;
    return it ? { sid: it.serverId, ipos: [+it.pos.x.toFixed(2), +it.pos.y.toFixed(2), +it.pos.z.toFixed(2)], ppos: [+p.pos.x.toFixed(2), +p.pos.y.toFixed(2), +p.pos.z.toFixed(2)], rooted: !!p.station?.rooted } : 'no-item';
  })()`);
  console.log('probe:', JSON.stringify(st));
} finally {
  await closeClient(client);
}
