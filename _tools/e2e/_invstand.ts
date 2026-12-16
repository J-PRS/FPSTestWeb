/**
 * _invstand.ts - the minimal possible repro: throw at feet, STAND STILL
 * inside the ring. No walking, no warps, no input injection. If the scan
 * can't open for a stationary body already inside the trigger, the bug
 * is in the scan conditions themselves.
 *
 *   E2E_GPU=1 bun _tools/e2e/_invstand.ts
 */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5500/?debug&room=invstand&bots=0&mode=headhunt&map=rimrock&net=ws';
const client = await launchClient(url);

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected. throwing straight down...');
  await client.page.evaluate(`(() => {
    const nm = window.__test.networkManager;
    window.__wireEvents = [];
    for (const k of ['onInvUse', 'onInvBreak', 'onInvDone']) {
      const orig = nm[k]?.bind(nm);
      nm[k] = (...a) => {
        window.__wireEvents.push({ ev: k, pid: a[1], local: nm.localPlayerId, at: performance.now() | 0 });
        return orig ? orig(...a) : undefined;
      };
    }
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.pitch = -1.45; // straight down - seats at the feet
    window.__test.entities.deployables.deploy();
  })()`);
  // Wait for the seat, then stand absolutely still and sample.
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation' && !i.dead)`, 12000);
  const seat = await client.test<string>(`(() => {
    const p = window.__test.player;
    const i = window.__test.entities.deployables.items.find((x) => x.kind === 'invstation' && !x.dead);
    const dx = p.pos.x - i.pos.x, dz = p.pos.z - i.pos.z;
    return JSON.stringify({
      sid: i.serverId ?? null,
      planarDist: +Math.hypot(dx, dz).toFixed(2),
      py: +p.pos.y.toFixed(2), iy: +i.pos.y.toFixed(2),
    });
  })()`);
  console.log('seated, standing inside ring:', seat);

  await client.page.evaluate(`(() => {
    window.__samples = [];
    window.__sampler = setInterval(() => {
      const pp = window.__test.player;
      const inv = (window.__test.entities.deployables.items ?? []).find((x) => x.kind === 'invstation' && !x.dead);
      window.__samples.push({
        t: performance.now() | 0,
        rooted: pp.station?.rooted ?? false,
        frac: +(pp.stationChannelFrac ?? -1).toFixed(2),
        belt: +pp.beltCharges.toFixed(1),
        x: +pp.pos.x.toFixed(2), z: +pp.pos.z.toFixed(2), keys: Object.keys(pp.input.keys).filter((k) => pp.input.keys[k]).length, dist: inv ? +Math.hypot(pp.pos.x - inv.pos.x, pp.pos.z - inv.pos.z).toFixed(2) : -1,
        sid: inv?.serverId ?? null,
      });
    }, 250);
  })()`);
  await sleep(8000);
  await client.page.evaluate(`clearInterval(window.__sampler)`);
  const out = JSON.parse(await client.test<string>(`JSON.stringify({ s: window.__samples, belt: window.__test.player.beltCharges })`));
  const rooted = out.s.filter((x: { rooted: boolean }) => x.rooted);
  console.log('samples:', out.s.length, 'rooted:', rooted.length);
  console.log('first 3:', JSON.stringify(out.s.slice(0, 3)));
  console.log('last 3:', JSON.stringify(out.s.slice(-3)));
  console.log('final belt:', out.belt);
  console.log('wire events seen by client:', await client.test<string>(`JSON.stringify(window.__wireEvents)`));
  console.log('localPlayerId:', await client.test<string>(`window.__test.networkManager.localPlayerId`));
  if (rooted.length > 0) {
    console.log('ROOTED! first:', JSON.stringify(rooted[0]), 'last:', JSON.stringify(rooted[rooted.length - 1]));
  } else {
    console.log('NEVER ROOTED - scan never opened for a stationary in-ring body');
  }
} finally {
  await closeClient(client);
}
