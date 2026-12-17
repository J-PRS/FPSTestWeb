/**
 * _invprobe.ts - invstation end-to-end reproduction on the REAL wire:
 * real client, real throw path (packItem + deploy()), real pod flight,
 * real seating claim, then walk-on and watch every gate.
 *
 *   E2E_GPU=1 bun _tools/e2e/_invprobe.ts
 *
 * Answers, in order:
 *   1. does the seating claim leave the client (sendDeploy wrapped)?
 *   2. does it reach the server (invdbg.log deploy-claim, non-BOT pid)?
 *   3. does the server scan see the body (invdbg scan lines, gate truth)?
 *   4. does the channel open (invUse) and complete (invDone)?
 */
import { launchClient, closeClient } from './browser.ts';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LOG = 'C:/TEMP/_WEB/FPSWebTest/_scratch/invdbg.log';
const logBefore = existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').length : 0;
const newLogLines = (): string[] => {
  if (!existsSync(LOG)) {return ['<no invdbg.log>'];}
  return readFileSync(LOG, 'utf8').split('\n').slice(logBefore).filter((l) => l.trim());
};

// The user's own live stack: preview client :5500 + dev server :8000 -
// byte-for-byte the build they play. ?debug wires window.__test on prod.
const url = 'http://127.0.0.1:5500/?debug&room=invx2&bots=0&mode=headhunt&map=rimrock&net=ws';
const client = await launchClient(url);

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected. throwing invstation via the real deploy path...');

  // Wrap sendDeploy BEFORE the throw: moment of truth #1 is client-side.
  await client.page.evaluate(`(() => {
    const nm = window.__test.networkManager;
    window.__deployCalls = [];
    const orig = nm.sendDeploy.bind(nm);
    nm.sendDeploy = (kind, pos, vel) => {
      window.__deployCalls.push({ kind, pos: { x: pos.x, y: pos.y, z: pos.z }, at: performance.now(), connected: nm.isConnected() });
      orig(kind, pos, vel);
    };
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.beltCharges = 10;
    p.pitch = -0.14; // REALISTIC user throw: nearly level, sails at 30m/s
    // Pod flight sampler: per-frame position/velocity of every pod until
    // it seats - the appears-at-my-feet report means the flight never happens.
    window.__podLog = [];
    window.__podTimer = setInterval(() => {
      const pods = window.__test.entities.deployables.pods ?? [];
      for (const pod of pods) {
        window.__podLog.push({ t: performance.now() | 0, x: +pod.pos.x.toFixed(2), y: +pod.pos.y.toFixed(2), z: +pod.pos.z.toFixed(2), spd: +pod.vel.length().toFixed(1), landed: pod.landed });
      }
    }, 50);
    window.__playerAtThrow = { x: +p.pos.x.toFixed(2), y: +p.pos.y.toFixed(2), z: +p.pos.z.toFixed(2), pitch: p.pitch, yaw: +p.yaw.toFixed(2) };
    window.__test.entities.deployables.deploy();
  })()`);

  // Poll for the pod to fly, land, seat (real ballistic flight).
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation') || window.__deployCalls.length > 0`, 15000).catch(() => null);
  await sleep(1500);
  const seatInfo = await client.test<string>(`(() => {
    const items = window.__test.entities.deployables.items ?? [];
    const inv = items.find((i) => i.kind === 'invstation');
    return JSON.stringify({
      deployCalls: window.__deployCalls,
      itemExists: !!inv,
      itemPos: inv ? { x: +inv.pos.x.toFixed(2), y: +inv.pos.y.toFixed(2), z: +inv.pos.z.toFixed(2) } : null,
      belt: window.__test.player.beltCharges,
      connected: window.__test.networkManager.isConnected(),
      pid: window.__test.networkManager.localPlayerId,
      playerAtThrow: window.__playerAtThrow,
      playerNow: { x: +window.__test.player.pos.x.toFixed(2), y: +window.__test.player.pos.y.toFixed(2), z: +window.__test.player.pos.z.toFixed(2) },
      podLog: window.__podLog,
    });
  })()`);
  console.log('after-seat client truth:', seatInfo);

  // SECOND THROW phase: real X key path, full belt, one seated already.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.beltCharges = 10; // full belt - kills the economy theory
    p.pitch = -0.55;
    window.__beltBefore = p.beltCharges;
    window.__lockBefore = p.throwLockT;
  })()`);
  // Engage pointer lock through the real canvas click first - without it
  // the input layer ignores key events entirely (probe artifact, not a bug).
  await client.page.mouse.click(400, 300);
  await sleep(400);
  await client.page.keyboard.down('KeyX');
  await sleep(120);
  await client.page.keyboard.up('KeyX');
  await sleep(2500);
  const secondThrow = await client.test<string>(`JSON.stringify({
    beltBefore: window.__beltBefore, lockBefore: window.__lockBefore,
    beltAfter: window.__test.player.beltCharges,
    lockAfter: window.__test.player.throwLockT,
    invCount: (window.__test.entities.deployables.items ?? []).filter((i) => i.kind === 'invstation').length,
    packItem: window.__test.player.packItem,
    keys: window.__test.player.input.keys['KeyX'] ?? null,
  })`);
  console.log('second-throw truth (real X key):', secondThrow);

  console.log('--- invdbg lines since start (claim arrival = truth #2) ---');
  for (const l of newLogLines()) {console.log('  ', l.slice(0, 220));}

  // WALK-IN phase - the user's exact repro: 8m away, hold W toward the
  // station, sample speed every 500ms, watch whether invUse ever fires.
  const seated0 = JSON.parse(seatInfo);
  if (seated0.itemPos) {
    const { x, z } = seated0.itemPos;
    await client.page.evaluate(`(() => {
      const p = window.__test.player;
      // Stand 8m east of the station, face it, then hold W - real input path.
      const ty = window.__test.terrain.getRenderedHeight(${x} + 8, ${z});
      p.pos.set(${x} + 8, ty + 1.5, ${z});
      p.vel.set(0, 0, 0);
      p.yaw = -Math.PI / 2; // forward = (sin yaw, _, cos yaw) -> -x
      p.syncMovement?.();
      p.markTeleport?.();
      window.__walkLog = [];
      window.__walkTimer = setInterval(() => {
        const pp = window.__test.player;
        window.__walkLog.push({ t: performance.now() | 0, x: +pp.pos.x.toFixed(2), y: +pp.pos.y.toFixed(2), z: +pp.pos.z.toFixed(2), spd: +pp.vel.length().toFixed(2), rooted: pp.stationRefit?.rooted ?? null });
      }, 500);
      p.input.keys['KeyW'] = true;
    })()`);
    console.log('walk-in: holding W toward the station for 10s...');
    await sleep(10000);
    await client.page.evaluate(`(() => { window.__test.player.input.keys['KeyW'] = false; clearInterval(window.__walkTimer); })()`);
    const walk = await client.test<string>(`JSON.stringify({ log: window.__walkLog.slice(-14), rootedNow: window.__test.player.stationRefit?.rooted ?? null })`);
    console.log('walk-in truth:', walk);
    console.log('--- invdbg during walk-in ---');
    for (const l of newLogLines()) {console.log('  ', l.slice(0, 260));}
  }

  // Walk-on: warp next to the seated station via the honest teleport path
  // (pos + syncMovement + markTeleport), zero velocity, then stand still.
  const seated = JSON.parse(seatInfo);
  if (!seated.itemPos) {
    console.log('NO SEATED ITEM - the pod never became a station. dead end.');
  } else {
    const { x, z } = seated.itemPos;
    await client.page.evaluate(`(() => {
      const p = window.__test.player;
      const ty = window.__test.terrain.getRenderedHeight(${x} + 1.2, ${z});
      p.pos.set(${x} + 1.2, ty + 2, ${z});
      p.vel.set(0, 0, 0);
      p.syncMovement?.();
      p.markTeleport?.();
    })()`);
    console.log(`warped beside station at x=${(x + 1.2).toFixed(1)} z=${z.toFixed(1)} - standing still 8s...`);
    await sleep(8000);

    const chanInfo = await client.test<string>(`(() => {
      const p = window.__test.player;
      return JSON.stringify({
        pos: { x: +p.pos.x.toFixed(2), y: +p.pos.y.toFixed(2), z: +p.pos.z.toFixed(2) },
        vel: +p.vel.length().toFixed(2),
        rooted: !!document.querySelector('#refit-banner, .refit, [class*=refit]'),
        belt: p.beltCharges,
        stationRoot: p.stationRoot ?? null,
      });
    })()`);
    console.log('after-stand client truth:', chanInfo);
    console.log('--- invdbg scan lines (gate-by-gate = truth #3) ---');
    for (const l of newLogLines()) {console.log('  ', l.slice(0, 260));}
  }
} finally {
  writeFileSync('_scratch/invprobe-done.txt', 'done');
  await closeClient(client);
}
