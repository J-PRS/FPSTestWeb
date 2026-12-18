/**
 * objheal.ts - mid-session object-lane detect-then-heal proof.
 *
 *   E2E_GPU=1 bun _tools/e2e/objheal.ts
 *
 * deployheal.ts proves the roster heal across a RECONNECT resync. This
 * probe closes the other half of the spec loop: on a HEALTHY lane, a
 * mid-session object desync must be detected by the statehash audit,
 * pull a snapshotRequest('object'), and converge - no reconnect, no
 * manual intervention. A phantom deploy replica (the lost-deployGone
 * shape) is injected live; the lane itself must then:
 *
 *   1. detect it  - at least one DEPLOY DESYNC warn (non-vacuity: the
 *      divergence was real and seen),
 *   2. heal it    - phantom reaped by the roster replay the objReq pulls,
 *   3. stay healed - zero further deploy desync warns in a trailing
 *      window (the loop closed, not flapping).
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
import { check, checkCount } from './check.ts';

const desyncs: { t: number; line: string }[] = [];
const stack = await upStack();
const client = await launchClient(stack.clientUrl('&room=objheal&bots=2'));
client.page.on('console', (m) => {
  const t = m.text();
  if (/DEPLOY.*DESYNC/i.test(t)) {desyncs.push({ t: Date.now(), line: t.slice(0, 200) });}
});

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  // Past the 5s admission warmup or the audit rightly ignores the lane.
  await new Promise((r) => setTimeout(r, 6000));

  const pos = await client.test<{ x: number; y: number; z: number }>(
    `({ x: t.player.pos.x, y: t.player.pos.y, z: t.player.pos.z })`,
  );
  await client.test(
    `t.entities.deployables.remoteSpawn(9999, { owner: 'ghost-midsession', kind: 'mine', pos: { x: ${pos.x + 3}, y: ${pos.y}, z: ${pos.z} } })`,
  );
  await client.waitFor(`t.entities.deployables.remoteReplicas().has(9999)`, 8000);
  const t0 = Date.now();
  check(true, 'phantom injected on a healthy lane');

  // Detection + heal, no reconnect: the audit cadence is seconds, the
  // persistence streak a few checks, the cooldown gates repeat pulls -
  // 60s is generous for the whole loop.
  await client.waitFor(`!t.entities.deployables.remoteReplicas().has(9999)`, 60000);
  const healedAt = Date.now();
  check(true, `phantom reaped mid-session ${(((healedAt - t0) / 1000)).toFixed(1)}s after injection - no reconnect`);
  check(desyncs.length >= 1, `detection fired first (${desyncs.length} DEPLOY DESYNC warns before heal)`);

  // Trailing window: a closed loop stays silent. Flapping (reap ->
  // re-desync -> re-reap) means the heal and the hash disagree about
  // membership semantics - that IS the bug shape this probe exists for.
  await new Promise((r) => setTimeout(r, 12000));
  const trailing = desyncs.filter((d) => d.t > healedAt);
  check(trailing.length === 0, `loop stayed closed (${trailing.length} warns in 12s trailing window)`);
  for (const d of trailing.slice(0, 4)) {console.log(`    flap: ${d.line}`);}
} finally {
  await closeClient(client);
  stack.down();
}
console.log(`\n${checkCount()} checks passed`);
