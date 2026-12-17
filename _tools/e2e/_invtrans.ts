/** _invtrans.ts - does the invstation wire path survive WT vs WS?
 *  Capture invUse/invDone arrival + rooted DURING the channel window.
 *  Usage: E2E_GPU=1 bun _tools/e2e/_invtrans.ts [ws|wt] */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lane = process.argv[2] ?? 'wt';
const room = 'invtrans' + lane;
const client = await launchClient(`http://127.0.0.1:5500/?debug&room=${room}&bots=0&mode=headhunt&map=rimrock&net=${lane}`);
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.page.evaluate(`(() => {
    const nm = window.__test.networkManager;
    window.__wireEvents = [];
    for (const k of ['onInvUse', 'onInvBreak', 'onInvDone']) {
      const orig = nm[k]?.bind(nm);
      nm[k] = (...a) => {
        window.__wireEvents.push({ ev: k, t: performance.now() | 0, args: JSON.stringify(a).slice(0, 120) });
        return orig ? orig(...a) : undefined;
      };
    }
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.beltCharges = 5;
    p.pitch = -1.45;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation' && !i.dead && i.serverId !== undefined)`, 12000).catch(() => {});
  // sample rooted every 250ms for 7s - catch the channel window live
  const samples: unknown[] = [];
  for (let x = 0; x < 28; x += 1) {
    samples.push(await client.page.evaluate(`({
      t: performance.now() | 0,
      rooted: !!window.__test.player.station?.rooted,
      frac: window.__test.player.station?.channelFrac ?? null,
      belt: window.__test.player.beltCharges,
      ev: (window.__wireEvents ?? []).length,
    })`));
    await sleep(250);
  }
  const evs = await client.page.evaluate(`window.__wireEvents ?? []`);
  const tier = await client.page.evaluate(`window.__test.networkManager?.transportTier ?? window.__test.netTier ?? '?'`);
  console.log('lane:', lane, 'tier:', tier);
  console.log('events:', JSON.stringify(evs));
  const rootedSamples = samples.filter((s) => (s as { rooted: boolean }).rooted);
  console.log('rooted samples:', rootedSamples.length, 'of 28');
  console.log('belt path:', samples.map((s) => (s as { belt: number }).belt).join(','));
} finally {
  await closeClient(client);
}
