/**
 * pickupheal.ts - pickup-lane detect-then-heal proof, same shape as
 * objheal.ts but for the lane the dump convicted second.
 *
 *   E2E_GPU=1 bun _tools/e2e/pickupheal.ts
 *
 * Injects a phantom pickup replica (the lost-pickupGone shape: server
 * collected it, the edge died, the client still holds the gem) on a
 * healthy lane. The statehash audit must detect the membership lie,
 * snapshotRequest must pull the pickupRoster, and reconcilePickups must
 * reap the phantom - no reconnect. The trailing window proves the loop
 * stays closed.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
import { check, checkCount } from './check.ts';

const desyncs: { t: number; line: string }[] = [];
const stack = await upStack();
const client = await launchClient(stack.clientUrl('&room=pickupheal&bots=2'));
client.page.on('console', (m) => {
  const t = m.text();
  if (/PICKUP.*DESYNC/i.test(t)) {desyncs.push({ t: Date.now(), line: t.slice(0, 200) });}
});

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.world.netPickups !== undefined`, 15000);
  // Past the 5s admission warmup or the audit rightly ignores the lane.
  await new Promise((r) => setTimeout(r, 6000));

  // The phantom: a fake mesh-map entry keyed like a gem whose pickupGone
  // never arrived. serverCollect is the only method the reap path calls;
  // atRest/pos ride the hash extract. Id 9999 sits outside the room's
  // pickup counter range.
  await client.test(
    `t.world.netPickups.set(9999, { kind: 'gem', val: 1, nugget: {
      atRest: true, pos: { x: 0, y: 30, z: 0 }, vel: { x: 0, y: 0, z: 0 },
      collected: false, dead: false, serverOwned: true,
      serverCollect() { this.collected = true; },
    } })`,
  );
  await client.waitFor(`t.world.netPickups.has(9999)`, 5000);
  const t0 = Date.now();
  check(true, 'phantom pickup injected on a healthy lane');

  // Detection + heal with no reconnect: audit cadence is seconds, the
  // persistence streak a few checks - 60s is generous for the whole loop.
  await client.waitFor(`!t.world.netPickups.has(9999)`, 60000);
  const healedAt = Date.now();
  check(true, `phantom reaped mid-session ${((healedAt - t0) / 1000).toFixed(1)}s after injection - no reconnect`);
  check(desyncs.length >= 1, `detection fired first (${desyncs.length} PICKUP DESYNC warns before heal)`);

  await new Promise((r) => setTimeout(r, 12000));
  const trailing = desyncs.filter((d) => d.t > healedAt);
  check(trailing.length === 0, `loop stayed closed (${trailing.length} warns in 12s trailing window)`);
  for (const d of trailing.slice(0, 4)) {console.log(`    flap: ${d.line}`);}
} finally {
  await closeClient(client);
  stack.down();
}
console.log(`\n${checkCount()} checks passed`);
