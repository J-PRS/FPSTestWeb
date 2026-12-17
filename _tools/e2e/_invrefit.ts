/**
 * _invrefit.ts - THE loop, proven on the live wire: throw (belt 5 -> 1),
 * walk on, root freezes you, channel completes, belt refills to 5.
 * Real headless client on :5500, real dev server on :8000. No warps
 * onto the pad - the walk-in is honest input, W held toward it.
 *
 *   E2E_GPU=1 bun _tools/e2e/_invrefit.ts
 */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5500/?debug&room=invrefit&bots=0&mode=headhunt&map=rimrock&net=ws';
const client = await launchClient(url);
let fails = 0;
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} - ${detail}`);
  if (!ok) {fails += 1;}
};

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);

  // Honest throw: spawn belt is 5, cost 4 - no artificial top-up.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.pitch = -0.6;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation' && !i.dead && i.serverId !== undefined)`, 15000);
  const econ = await client.test<string>(`JSON.stringify({
    beltAfterThrow: window.__test.player.beltCharges,
    pos: (() => { const i = window.__test.entities.deployables.items.find((x) => x.kind === 'invstation' && !x.dead); return { x: i.pos.x, y: i.pos.y, z: i.pos.z }; })(),
  })`);
  const { beltAfterThrow, pos } = JSON.parse(econ);
  console.log(`throw truth: belt ${beltAfterThrow} (5 spawn - 4 cost), station at`, pos);
  check('belt spent at release', beltAfterThrow <= 1.5, `belt=${beltAfterThrow}`);

  // Honest walk-in: stand 6m east, face it, hold W through the real input.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    const ty = window.__test.terrain.getRenderedHeight(${pos.x} + 6, ${pos.z});
    p.pos.set(${pos.x} + 6, ty + 1, ${pos.z});
    p.vel.set(0, 0, 0);
    p.yaw = -Math.PI / 2;
    p.syncMovement?.();
    p.markTeleport?.();
    window.__samples = [];
    window.__sampler = setInterval(() => {
      const pp = window.__test.player;
      window.__samples.push({
        t: performance.now() | 0,
        spd: +pp.vel.length().toFixed(2),
        rooted: pp.stationRefit?.rooted ?? false,
        frac: +(pp.stationRefit?.stationChannelFrac ?? -1).toFixed(2),
        belt: +pp.beltCharges.toFixed(1),
        x: +pp.pos.x.toFixed(2),
      });
    }, 300);
    p.input.keys['KeyW'] = true;
  })()`);
  console.log('walking in (W held, real input path)...');
  await sleep(9000);
  await client.page.evaluate(`(() => { window.__test.player.input.keys['KeyW'] = false; clearInterval(window.__sampler); })()`);
  const out = JSON.parse(await client.test<string>(`JSON.stringify({
    samples: window.__samples,
    beltNow: window.__test.player.beltCharges,
  })`));

  const rootedSamples = out.samples.filter((s: { rooted: boolean }) => s.rooted);
  const firstRoot = rootedSamples[0];
  const lastRoot = rootedSamples[rootedSamples.length - 1];
  console.log('rooted samples:', rootedSamples.length, 'of', out.samples.length);
  if (firstRoot) {console.log('first rooted:', JSON.stringify(firstRoot), 'last rooted:', JSON.stringify(lastRoot));}
  console.log('belt after everything:', out.beltNow);
  console.log('tail:', JSON.stringify(out.samples.slice(-4)));

  check('walk-in rooted the player', rootedSamples.length >= 2, `${rootedSamples.length} rooted samples`);
  check('freeze real - speed collapses inside root', rootedSamples.every((s: { spd: number }) => s.spd < 1.5), `speeds in root: ${[...new Set(rootedSamples.map((s: { spd: number }) => s.spd))].join(',')}`);
  check('channel progressed (frac counts down)', firstRoot && lastRoot && lastRoot.frac < firstRoot.frac, firstRoot ? `frac ${firstRoot.frac} -> ${lastRoot.frac}` : 'never rooted');
  check('belt refilled by the refit (1 -> 5)', out.beltNow >= 4.5, `belt=${out.beltNow}`);
} finally {
  await closeClient(client);
}
console.log(fails === 0 ? 'ALL PASS' : `${fails} FAILURES`);
process.exit(fails === 0 ? 0 : 1);
