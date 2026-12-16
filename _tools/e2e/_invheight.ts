/** _invheight.ts - how far does the seated station float above the
 *  rendered terrain at its own x,z? Throws on real rimrock slopes,
 *  several samples, then reports seat-error per plant. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=invh&bots=0&mode=headhunt&map=rimrock&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  for (let n = 0; n < 3; n += 1) {
    await client.page.evaluate(`(() => {
      const p = window.__test.player;
      p.packItem = 'invstation'; p.beltCharges = 5;
      p.pitch = [-0.3, -0.7, -1.2][${n}];
      p.yaw = Math.random() * 6.28;
      window.__test.entities.deployables.deploy();
    })()`);
    await sleep(4500); // let this one seat before the next throw
  }
  await sleep(2000);
  const out = await client.test<string>(`(() => {
    const t = window.__test.terrain;
    const items = (window.__test.entities.deployables.items ?? []).filter((i) => i.kind === 'invstation' && !i.dead);
    return JSON.stringify(items.map((i) => {
      const ground = t.getRenderedHeight(i.pos.x, i.pos.z);
      return {
        iy: +i.pos.y.toFixed(2), ground: +ground.toFixed(2),
        floatErr: +(i.pos.y - ground).toFixed(2),
        sid: i.serverId ?? null,
      };
    }));
  })()`);
  console.log('seat heights vs rendered terrain:', out);
} finally {
  await closeClient(client);
}
