/**
 * _invghost.ts - ghost-plant cull verification on the real wire:
 *
 *   E2E_GPU=1 bun _tools/e2e/_invghost.ts
 *
 * Case 1 (the bug): pod seats >40m from the player - server refuses
 *   'toofar' silently, client visual must die on the grace expiry with
 *   the belt refunded. Simulated deterministically by warping the
 *   player 150m away mid-flight so the landing claim is out of range.
 * Case 2 (regression): a normal close plant must SURVIVE - ack arrives,
 *   serverId stamps, cull never fires.
 */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5500/?debug&room=invghost&bots=0&mode=headhunt&map=rimrock&net=ws';
const client = await launchClient(url);
let fails = 0;
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} - ${detail}`);
  if (!ok) {fails += 1;}
};

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected.');

  // --- CASE 1: out-of-range plant -> ghost -> culled + refunded ---
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.beltCharges = 10;
    p.pitch = -0.2; // flat throw - a few seconds of flight for the warp
    window.__origin = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
    window.__test.entities.deployables.deploy();
  })()`);
  await sleep(300); // pod airborne
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.pos.x += 150; // warp far - the seating claim lands out of range
  })()`);
  // Wait for seating (item appears) then watch it die on the grace.
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation' && !i.dead)`, 12000).catch(() => null);
  const seat = await client.test<string>(`(() => {
    const inv = (window.__test.entities.deployables.items ?? []).find((i) => i.kind === 'invstation');
    return JSON.stringify({ exists: !!inv, serverId: inv?.serverId ?? null });
  })()`);
  console.log('case1 post-seat:', seat);
  await sleep(4200); // grace is 3s - the cull must have fired by now
  const cull = await client.test<string>(`(() => {
    const items = window.__test.entities.deployables.items ?? [];
    const inv = items.find((i) => i.kind === 'invstation');
    return JSON.stringify({
      gone: !inv || inv.dead,
      serverId: inv?.serverId ?? null,
      belt: window.__test.player.beltCharges,
    });
  })()`);
  console.log('case1 post-grace:', cull);
  const c1 = JSON.parse(cull);
  check('ghost culled', c1.gone === true, `gone=${c1.gone} serverId=${c1.serverId}`);
  check('belt refunded', c1.belt >= 9, `belt=${c1.belt} (threw at 10, cost 4, refund +4, plus trickle regen)`);

  // --- CASE 2: close plant survives - no false positive ---
  const pre = await client.test<string>(`(() => {
    const p = window.__test.player;
    const dep = window.__test.entities.deployables;
    return JSON.stringify({
      belt: p.beltCharges, lock: +p.throwLockT.toFixed(2), packItem: p.packItem,
      pods: (dep.pods ?? []).length, items: (dep.items ?? []).filter((i) => !i.dead).length,
      instagib: !!p.armory?.instagib,
    });
  })()`);
  console.log('case2 pre-throw gate state:', pre);
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.pos.x = window.__origin.x; p.pos.y = window.__origin.y; p.pos.z = window.__origin.z;
    p.vel.set(0, 0, 0);
    p.beltCharges = 10;
    p.packItem = 'invstation';
    p.pitch = -0.6; // at the dirt ahead - seats close, claim in range
    window.__test.entities.deployables.deploy();
  })()`);
  await sleep(1200);
  const post = await client.test<string>(`(() => {
    const p = window.__test.player;
    const dep = window.__test.entities.deployables;
    return JSON.stringify({
      belt: p.beltCharges, lock: +p.throwLockT.toFixed(2),
      pods: (dep.pods ?? []).map((x) => ({ kind: x.kind, landed: x.landed, ttl: +x.ttl.toFixed(1) })),
      items: (dep.items ?? []).map((i) => ({ kind: i.kind, dead: i.dead })),
    });
  })()`);
  console.log('case2 post-throw:', post);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).filter((i) => i.kind === 'invstation' && !i.dead).length > 0`, 12000).catch(() => null);
  const early = await client.test<string>(`(() => {
    const items = window.__test.entities.deployables.items ?? [];
    const live = items.filter((i) => i.kind === 'invstation' && !i.dead);
    return JSON.stringify({ alive: live.length, serverId: live[0]?.serverId ?? null });
  })()`);
  console.log('case2 at-seating:', early);
  await sleep(4500); // well past the grace - a false positive would fire
  const surv = await client.test<string>(`(() => {
    const items = window.__test.entities.deployables.items ?? [];
    const live = items.filter((i) => i.kind === 'invstation' && !i.dead);
    return JSON.stringify({
      alive: live.length,
      serverId: live[0]?.serverId ?? null,
      belt: window.__test.player.beltCharges,
    });
  })()`);
  console.log('case2 post-grace:', surv);
  const c2 = JSON.parse(surv);
  check('legit plant survives', c2.alive === 1 && c2.serverId !== null, `alive=${c2.alive} serverId=${c2.serverId}`);

  // The dump ring: noteDeploy lines present for both outcomes.
  const dump = await client.test<string>(`(() => {
    // trigger the same assembly path Alt+Q uses if exposed; otherwise
    // read the ring indirectly - noteDeploy output is verified live.
    return 'see live test';
  })()`);
  console.log(dump);
} finally {
  await closeClient(client);
}
console.log(fails === 0 ? 'ALL PASS' : `${fails} FAILURES`);
process.exit(fails === 0 ? 0 : 1);
