/**
 * _invwalk.ts - the user's actual repro: walk THROUGH the station with
 * real held keys (pointer lock engaged, real keyboard events). Watches
 * the wire: does invUse fire for a mover? Does invBreak eat it?
 *
 *   E2E_GPU=1 bun _tools/e2e/_invwalk.ts
 */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=invwalk&bots=0&mode=headhunt&map=rimrock&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  // Engage pointer lock through the real click - key events need it.
  await client.page.mouse.click(640, 400);
  await sleep(400);
  await client.page.evaluate(`(() => {
    const nm = window.__test.networkManager;
    window.__wireEvents = [];
    for (const k of ['onInvUse', 'onInvBreak', 'onInvDone']) {
      const orig = nm[k]?.bind(nm);
      nm[k] = (...a) => {
        window.__wireEvents.push({ ev: k, at: performance.now() | 0 });
        return orig ? orig(...a) : undefined;
      };
    }
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.pitch = -1.45;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation' && !i.dead && i.serverId !== undefined)`, 12000);

  // Walk away 6m, then turn around and walk back through the station -
  // real held W the whole time, like a player would.
  const walk = async (ms: number) => {
    await client.page.keyboard.down('KeyW');
    await sleep(ms);
    await client.page.keyboard.up('KeyW');
  };
  const face = async () => {
    // Face the station dead-on: compute yaw from player to station.
    await client.page.evaluate(`(() => {
      const p = window.__test.player;
      const i = window.__test.entities.deployables.items.find((x) => x.kind === 'invstation' && !x.dead);
      p.yaw = Math.atan2(i.pos.x - p.pos.x, i.pos.z - p.pos.z);
      p.pitch = 0;
    })()`);
  };
  // Walk away first (facing away): flip yaw pi.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    const i = window.__test.entities.deployables.items.find((x) => x.kind === 'invstation' && !x.dead);
    p.yaw = Math.atan2(p.pos.x - i.pos.x, p.pos.z - i.pos.z); // away
  })()`);
  console.log('walking away 2s...');
  await walk(2000);
  console.log('turning, walking back through for 4s (W held)...');
  await face();
  await client.page.evaluate(`window.__track = []; window.__tracker = setInterval(() => {
    const pp = window.__test.player;
    const i = (window.__test.entities.deployables.items ?? []).find((x) => x.kind === 'invstation' && !x.dead);
    window.__track.push({ d: +Math.hypot(pp.pos.x - i.pos.x, pp.pos.z - i.pos.z).toFixed(2), spd: +pp.vel.length().toFixed(1), rooted: pp.station?.rooted ?? false, t: performance.now() | 0 });
  }, 150)`);
  await walk(4000);
  await client.page.evaluate(`clearInterval(window.__tracker)`);
  const out = JSON.parse(await client.test<string>(`JSON.stringify({
    track: window.__track,
    ev: window.__wireEvents,
    rootedNow: window.__test.player.station?.rooted,
    frac: window.__test.player.stationChannelFrac,
  })`));
  const closest = Math.min(...out.track.map((s: { d: number }) => s.d));
  const maxSpd = Math.max(...out.track.map((s: { spd: number }) => s.spd));
  console.log('closest approach:', closest, 'm, max walk speed:', maxSpd);
  console.log('rooted samples:', out.track.filter((s: { rooted: boolean }) => s.rooted).length);
  console.log('wire events:', JSON.stringify(out.ev));
  console.log('track tail:', JSON.stringify(out.track.slice(-6)));
} finally {
  await closeClient(client);
}
