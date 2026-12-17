/**
 * _invmagnet.ts - the three open invstation questions, measured on the
 * real :5500 build against the live :8000 server:
 *   1. TILT: seated deck group quaternion - identity means upright.
 *   2. COLLISION: drop the player 2.5m over the deck center - feet must
 *      settle on the hull top (pos.y + bodyH), not sink to terrain.
 *   3. MAGNET: walk near the ring edge, watch invUse snap the body onto
 *      the plate TOP at the center (the Tribes kiosk pull-in).
 *
 *   E2E_GPU=1 bun _tools/e2e/_invmagnet.ts
 */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5500/?debug&room=invmag&bots=0&mode=headhunt&map=rimrock&net=ws';
const client = await launchClient(url);

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected - planting invstation');
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.beltCharges = 10;
    p.pitch = -0.55;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation')`, 10000).catch(() => null);
  await sleep(1200);

  const truth1 = await client.test<string>(`(() => {
    const inv = (window.__test.entities.deployables.items ?? []).find((i) => i.kind === 'invstation')
      ?? [...window.__test.entities.deployables.remotes.values()].find((i) => i.kind === 'invstation');
    if (!inv) {return JSON.stringify({ err: 'no station anywhere' });}
    const g = inv.v?.group ?? inv.group;
    return JSON.stringify({
      pos: { x: +inv.pos.x.toFixed(2), y: +inv.pos.y.toFixed(2), z: +inv.pos.z.toFixed(2) },
      quat: g ? { x: +g.quaternion.x.toFixed(3), y: +g.quaternion.y.toFixed(3), z: +g.quaternion.z.toFixed(3), w: +g.quaternion.w.toFixed(3) } : null,
      rotDeg: g ? { x: +(g.rotation.x * 57.3).toFixed(1), z: +(g.rotation.z * 57.3).toFixed(1) } : null,
      inItems: !!(window.__test.entities.deployables.items ?? []).find((i) => i.kind === 'invstation'),
      inRemotes: ![...window.__test.entities.deployables.remotes.values()].find((i) => i.kind === 'invstation') ? false : true,
      pillarScaleY: inv.v?.pillar?.scale.y ?? null,
    });
  })()`);
  console.log('TILT truth:', truth1);
  const st = JSON.parse(truth1);
  if (st.err) {throw new Error(st.err);}

  // COLLISION drop test: hover 2.5m over the deck center, zero velocity,
  // fall, sample where the feet settle for 3s.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.pos.set(${st.pos.x}, ${st.pos.y} + 4.2, ${st.pos.z});
    p.vel.set(0, 0, 0);
    p.markTeleport?.();
    window.__dropLog = [];
    window.__dropTimer = setInterval(() => {
      const pp = window.__test.player;
      window.__dropLog.push({ y: +pp.pos.y.toFixed(3), vy: +pp.vel.y.toFixed(2), ground: pp.movement?.getState?.().grounded ?? null });
    }, 200);
  })()`);
  await sleep(3000);
  const drop = await client.test<string>(`(() => { clearInterval(window.__dropTimer); return JSON.stringify({
    dropLog: window.__dropLog.slice(-8),
    eyeHeight: window.__test.player.movement?.eyeHeight ?? null,
    stationTop: ${st.pos.y} + 0.45,
    terrainAt: window.__test.terrain.getRenderedHeight(${st.pos.x}, ${st.pos.z}),
  }); })()`);
  console.log('COLLISION drop truth:', drop);

  // MAGNET test: stand at the ring edge (1.9m east), wait for the scan,
  // watch the freeze snap x/z/y onto the plate top center.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    const ty = window.__test.terrain.getRenderedHeight(${st.pos.x} + 1.9, ${st.pos.z});
    p.pos.set(${st.pos.x} + 1.9, ty + 1.7, ${st.pos.z});
    p.vel.set(0, 0, 0);
    p.markTeleport?.();
    window.__magLog = [];
    window.__magTimer = setInterval(() => {
      const pp = window.__test.player;
      window.__magLog.push({ x: +pp.pos.x.toFixed(2), y: +pp.pos.y.toFixed(2), z: +pp.pos.z.toFixed(2), rooted: pp.stationRefit?.rooted ?? null, belt: pp.beltCharges });
    }, 300);
  })()`);
  await sleep(12000);
  const mag = await client.test<string>(`(() => { clearInterval(window.__magTimer); return JSON.stringify({
    magLog: window.__magLog,
    pinPos: window.__test.player.stationRefit?.pinPos ?? null,
    stationPos: { x: ${st.pos.x}, y: ${st.pos.y}, z: ${st.pos.z} },
  }); })()`);
  console.log('MAGNET truth:', mag);
} finally {
  await closeClient(client);
}
