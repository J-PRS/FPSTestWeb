/** _invshape.ts - one-shot: throw, wait for seat, dump the real item shape. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&mode=headhunt&map=rimrock&bots=0');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await sleep(1500);
  await client.test<string>(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation'; p.beltCharges = 10; p.vel.set(0, 0, 0); p.pitch = -1.2;
    window.__test.entities.deployables.deploy();
    return 'ok';
  })()`);
  await sleep(4000);
  const shape = await client.test<string>(`(() => {
    const dep = window.__test.entities.deployables;
    const it = dep.items.find((i) => i.kind === 'invstation');
    if (!it) {return 'no item yet, items=' + dep.items.map((i) => i.kind).join(',');}
    const v = it.v ?? {};
    return JSON.stringify({
      itemKeys: Object.keys(it),
      posType: it.pos ? (Array.isArray(it.pos) ? 'array' : typeof it.pos) : 'none',
      posKeys: it.pos ? Object.keys(it.pos).slice(0, 6) : [],
      posXYZ: it.pos ? [it.pos.x, it.pos.y, it.pos.z] : null,
      vKeys: Object.keys(v).filter((k) => /chan|seat|open|act|prog/i.test(k)),
      vType: v.constructor?.name,
    });
  })()`);
  console.log('shape:', shape);
} finally {
  await closeClient(client);
}
