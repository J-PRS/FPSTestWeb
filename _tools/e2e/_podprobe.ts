/** _podprobe.ts - replicate the user's exact invstation throw conditions:
 *  rimrock headhunt with bots, WT transport, their spot/yaw/pitch. Samples
 *  the pod's ttl/pos for 10s - frozen ttl reproduces the user's bug. */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5500/?debug&room=podprobe&bots=8&mode=headhunt&map=rimrock';
const client = await launchClient(url);
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected - teleporting to the user spot and throwing...');
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.pos.set(232.6, 110.6, 518.2);
    p.packItem = 'invstation';
    p.beltCharges = 10;
    p.yaw = 3.69; p.pitch = -0.41;
    window.__test.entities.deployables.deploy();
  })()`);
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    const st = await client.page.evaluate(`(() => {
      const pods = window.__test.entities.deployables.pods ?? [];
      return { n: pods.length, ttl: pods[0] ? +pods[0].ttl.toFixed(2) : null,
        pos: pods[0] ? [+pods[0].pos.x.toFixed(1), +pods[0].pos.y.toFixed(1), +pods[0].pos.z.toFixed(1)] : null,
        landed: pods[0]?.landed, items: window.__test.entities.deployables.count,
        deploys: (window.__dpLen = window.__dpLen) };
    })()`);
    console.log(`t=${(i * 0.5).toFixed(1)}s`, JSON.stringify(st));
    if (st.n === 0 && i > 4) {console.log('pod gone (seated or fizzled)'); break;}
  }
} finally {
  await closeClient(client);
}
