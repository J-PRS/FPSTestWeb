/** _invwt.ts - ONE clean attributable run: force wt, verify the tier,
 *  plant at feet, stand, capture wire events + rooted live. The server
 *  invdbg now tags rooms, so the scan side is attributable externally. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=invwt1&bots=0&mode=headhunt&map=rimrock&net=wt');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(1500);
  const conn = await client.page.evaluate(`({ tier: window.__test.networkManager.getTransportTier?.() ?? '?' })`);
  console.log('conn:', JSON.stringify(conn));
  await client.page.evaluate(`(() => {
    const nm = window.__test.networkManager;
    window.__wireEvents = [];
    for (const k of ['onInvUse', 'onInvBreak', 'onInvDone']) {
      const orig = nm[k]?.bind(nm);
      nm[k] = (...a) => {
        window.__wireEvents.push({ ev: k, t: performance.now() | 0 });
        return orig ? orig(...a) : undefined;
      };
    }
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.beltCharges = 5;
    p.pitch = -1.45;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation' && !i.dead && i.serverId !== undefined)`, 12000).catch(() => console.log('never acked!'));
  for (let x = 0; x < 20; x += 1) {
    const s = await client.page.evaluate(`({
      rooted: !!window.__test.player.station?.rooted,
      frac: window.__test.player.station?.channelFrac ?? null,
      belt: window.__test.player.beltCharges,
      ev: (window.__wireEvents ?? []).map((e) => e.ev).join('+'),
    })`);
    if (x % 4 === 0 || (s as { rooted: boolean }).rooted) {console.log(x, JSON.stringify(s));}
    await sleep(300);
  }
} finally {
  await closeClient(client);
}
