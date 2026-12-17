/** _invhh.ts - reproduce the USER's exact conditions: headhunt-1 itself,
 *  bots and all, wt preferred. Plant, stand, watch the wire. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&mode=headhunt&map=rimrock&net=wt');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(1500);
  const tier = await client.page.evaluate(`window.__test.networkManager.getTransportTier?.() ?? '?'`);
  const room = await client.page.evaluate(`window.__test.networkManager.roomName ?? window.__test.roomName ?? '?'`);
  console.log('tier:', tier, 'room:', room);
  await client.page.evaluate(`(() => {
    const nm = window.__test.networkManager;
    window.__wireEvents = [];
    for (const k of ['onInvUse', 'onInvBreak', 'onInvDone']) {
      const orig = nm[k]?.bind(nm);
      nm[k] = (...a) => { window.__wireEvents.push(k); return orig ? orig(...a) : undefined; };
    }
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.beltCharges = 5;
    p.pitch = -1.45;
    window.__test.entities.deployables.deploy();
  })()`);
  // watch the pod: does it fly, does it seat, does the claim ack?
  for (let x = 0; x < 24; x += 1) {
    const s = await client.page.evaluate(`(() => {
      const dep = window.__test.entities.deployables;
      const it = (dep.items ?? []).find((i) => i.kind === 'invstation');
      const pod = (dep.pods ?? []).find((pd) => pd.kind === 'invstation');
      const p = window.__test.player;
      return {
        pod: pod ? [+pod.pos.x.toFixed(1), +pod.pos.y.toFixed(1), +pod.pos.z.toFixed(1)] : null,
        item: it ? { sid: it.serverId, pos: [+it.pos.x.toFixed(1), +it.pos.y.toFixed(1), +it.pos.z.toFixed(1)] } : null,
        pd: it ? +Math.hypot(p.pos.x - it.pos.x, p.pos.z - it.pos.z).toFixed(2) : null,
        rooted: !!p.station?.rooted, belt: p.beltCharges,
        ev: (window.__wireEvents ?? []).join('+'),
      };
    })()`);
    if (x % 3 === 0 || (s as { rooted: boolean }).rooted) {console.log(x, JSON.stringify(s));}
    await sleep(400);
  }
} finally {
  await closeClient(client);
}
