/** _invsteep.ts - steep 'at your feet' throw, high-frequency pod/item watch.
 *  Does the pod exist? where does it land? does an item ever mint? */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&mode=headhunt&map=rimrock&bots=0');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await sleep(1500);
  const pre = await client.test<string>(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation'; p.beltCharges = 10; p.vel.set(0, 0, 0); p.pitch = -1.2;
    window.__test.entities.deployables.deploy();
    return JSON.stringify({ pos: p.pos.toArray().map((v) => +v.toFixed(1)) });
  })()`);
  console.log('thrown at:', pre);
  for (let i = 0; i < 24; i += 1) {
    await sleep(250);
    const s = await client.test<string>(`(() => {
      const dep = window.__test.entities.deployables;
      const pods = (dep.pods ?? []).map((pod) => ({ k: pod.kind, p: [pod.pos.x, pod.pos.y, pod.pos.z].map((v) => +v.toFixed(1)), landed: Boolean(pod.landed) }));
      return JSON.stringify({
        pods,
        items: dep.items.map((it) => it.kind + '@' + [it.pos.x, it.pos.y, it.pos.z].map((v) => +v.toFixed(1)).join(',')),
        belt: window.__test.player.beltCharges,
      });
    })()`);
    console.log('s:', s);
  }
} finally {
  await closeClient(client);
}
