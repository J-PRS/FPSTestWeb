/**
 * _invcollide.ts - does the CLIENT movement actually collide with the
 * invstation hull? Drop test with internals exposed: the solidCols array,
 * the movement's dyn wiring, and per-frame feet-vs-top truth.
 *
 *   E2E_GPU=1 bun _tools/e2e/_invcollide.ts
 */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5500/?debug&room=invcoll&bots=0&mode=headhunt&map=rimrock&net=ws';
const client = await launchClient(url);

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.beltCharges = 10;
    p.pitch = -0.55;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation')`, 10000).catch(() => null);
  await sleep(1000);

  const wiring = await client.test<string>(`(() => {
    const dep = window.__test.entities.deployables;
    const inv = dep.items.find((i) => i.kind === 'invstation');
    const mv = window.__test.player.movement;
    const solid = mv?.surface?.solid;
    return JSON.stringify({
      stationPos: inv ? { x: +inv.pos.x.toFixed(2), y: +inv.pos.y.toFixed(2), z: +inv.pos.z.toFixed(2) } : null,
      solidColsLen: dep.solidCols?.length ?? 'n/a',
      solidColsFirst: dep.solidCols?.[0] ? JSON.parse(JSON.stringify(dep.solidCols[0])) : null,
      mvHasSolid: !!solid,
      dynIsSameArray: solid?.dyn === dep.solidCols,
      dynLen: solid?.dyn?.length ?? null,
    });
  })()`);
  console.log('WIRING truth:', wiring);
  const w = JSON.parse(wiring);
  if (!w.stationPos) {throw new Error('no station');}

  // Drop directly onto the center from 2m over the hull top, offline-style
  // slow samples: feet vs hull top per frame.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.pos.set(${w.stationPos.x}, ${w.stationPos.y} + 3.0, ${w.stationPos.z});
    p.vel.set(0, 0, 0);
    p.markTeleport?.();
    window.__cLog = [];
    window.__cTimer = setInterval(() => {
      const pp = window.__test.player;
      window.__cLog.push({ y: +pp.pos.y.toFixed(3), vy: +pp.vel.y.toFixed(2) });
    }, 100);
  })()`);
  await sleep(5000);
  const drop = await client.test<string>(`(() => { clearInterval(window.__cTimer); return JSON.stringify({
    log: window.__cLog,
    eye: window.__test.player.movement?.eyeHeight,
    hullTop: ${w.stationPos.y} + 0.45,
  }); })()`);
  console.log('DROP truth:', drop);
} finally {
  await closeClient(client);
}
