/** _invflight.ts - where does the thrown pod actually go? 0.5s samples. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=invflt&bots=0&mode=headhunt&map=rimrock&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    window.__p0 = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
    p.packItem = 'invstation'; p.beltCharges = 10; p.pitch = -0.55;
    window.__test.entities.deployables.deploy();
  })()`);
  for (let t = 0; t < 16; t += 1) {
    await sleep(500);
    const s = await client.test<string>(`(() => {
      const dep = window.__test.entities.deployables;
      const pod = (dep.pods ?? [])[0];
      const p = window.__test.player;
      return JSON.stringify(pod ? {
        t: 'pod', x: +pod.pos.x.toFixed(1), y: +pod.pos.y.toFixed(1), z: +pod.pos.z.toFixed(1),
        v: +pod.vel.length().toFixed(1), landed: pod.landed, ttl: +pod.ttl.toFixed(1),
        d0: +Math.hypot(pod.pos.x - window.__p0.x, pod.pos.z - window.__p0.z).toFixed(1),
        pd: +Math.hypot(pod.pos.x - p.pos.x, pod.pos.z - p.pos.z).toFixed(1),
      } : { t: 'gone', items: (dep.items ?? []).map((i) => ({ k: i.kind, dead: i.dead })) });
    })()`);
    console.log(`${(t * 0.5 + 0.5).toFixed(1)}s`, s);
  }
} finally {
  await closeClient(client);
}
