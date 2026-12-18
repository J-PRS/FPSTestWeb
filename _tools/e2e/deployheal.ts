/**
 * deployheal.ts - live-browser deployable roster-heal + post-reconnect
 * claim-flow proof.
 *
 *   E2E_GPU=1 bun _tools/e2e/deployheal.ts
 *
 * Extends the netheal silent-death repro into the deploy lane, the
 * desync class that ran 12 persistent statehash checks without healing
 * in the 2026-12-18 production dump:
 *
 *   1. Plant a mine pre-kill - proves the claim path and gives the lane
 *      a member to lose.
 *   2. Silent-kill the lane (no close frame, no onDisconnect).
 *   3. Outer reconnect reclaims the seat; the resync worldState carries
 *      the membership-complete deployRoster frame. The SAME wire ids
 *      must be present in netEntries() after - the roster heal keeping
 *      the gear instead of stranding or dropping it.
 *   4. Plant a SECOND mine on the reclaimed seat - proves claims still
 *      flow post-reconnect (input/claim continuity, the dump's
 *      "inputSync: server consumed 0" class).
 *   5. Zero DEPLOY desync warns across the whole run.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
import { check, checkCount } from './check.ts';

const noise: string[] = [];
const stack = await upStack();
const client = await launchClient(stack.clientUrl('&room=deployheal&bots=2'));
client.page.on('console', (m) => {
  const t = m.text();
  if (/DEPLOY.*DESYNC|contract violation|zombie lane|[Ss]ession rejected/.test(t)) {noise.push(t.slice(0, 260));}
});

const entries = (): Promise<number[]> =>
  client.test<number[]>(`t.entities.deployables.netEntries().map(([id]) => id)`);

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  const id1 = await client.test<string>(`t.networkManager.localPlayerId`);

  // 1. Plant at the feet - the server clamps to groundY, distance ~0.
  const pos = await client.test<{ x: number; y: number; z: number }>(
    `({ x: t.player.pos.x, y: t.player.pos.y, z: t.player.pos.z })`,
  );
  await client.test(`t.networkManager.sendDeploy('mine', { x: ${pos.x + 1.5}, y: ${pos.y}, z: ${pos.z + 1.5} })`);
  await client.waitFor(`t.entities.deployables.netEntries().length >= 1`, 15000);
  const pre = await entries();
  check(pre.length >= 1, `mine planted + acked pre-kill (ids=${pre.join(',')})`);

  // The stranded-replica repro: a phantom the server never issued, keyed
  // like a replica whose deployGone edge died in the blackout. Pre-fix
  // nothing could ever remove it (additive replay only); the roster
  // frame must reap it. Id 9999 sits outside the room's counter range.
  await client.test(
    `t.entities.deployables.remoteSpawn(9999, { owner: 'ghost-blackout', kind: 'mine', pos: { x: ${pos.x + 3}, y: ${pos.y}, z: ${pos.z} } })`,
  );
  await client.waitFor(`t.entities.deployables.netEntries().some(([id]) => id === 9999)`, 8000);
  check(true, 'phantom replica injected (the lost-deployGone repro)');

  // 2/3. Silent death, watchdog, reclaim - the netheal sequence.
  await client.test(`t.networkManager['ws'].disconnect()`);
  await client.waitFor(`!t.networkManager.isConnected()`, 30000);
  console.log('  lane killed silently - watchdog saw the drop, waiting for reclaim');
  await client.waitFor(
    `t.networkManager.isConnected() && t.networkManager.localPlayerId === '${id1}'`,
    45000,
  );
  check(true, `seat reclaimed (${id1})`);

  // The roster heal lands with the resync replay. Every pre-kill id must
  // survive - same membership on the reclaimed lane.
  await client.waitFor(
    `(() => { const have = new Set(t.entities.deployables.netEntries().map(([id]) => id)); return ${JSON.stringify(pre)}.every((id) => have.has(id)); })()`,
    15000,
  );
  const post = await entries();
  check(pre.every((id) => post.includes(id)), `pre-kill deploy ids survived the reconnect (${pre.join(',')} -> ${post.join(',')})`);
  // THE discriminating check: the phantom whose deployGone never existed
  // must be reaped by the roster diff - pre-fix it stranded forever.
  check(!post.includes(9999), `phantom reaped by roster heal (post ids=${post.join(',')})`);

  // 4. Claims must still flow on the reclaimed seat - the inputSync
  // blackout class dies here if the second plant never acks.
  const pos2 = await client.test<{ x: number; y: number; z: number }>(
    `({ x: t.player.pos.x, y: t.player.pos.y, z: t.player.pos.z })`,
  );
  await client.test(`t.networkManager.sendDeploy('mine', { x: ${pos2.x - 1.5}, y: ${pos2.y}, z: ${pos2.z - 1.5} })`);
  await client.waitFor(`t.entities.deployables.netEntries().length > ${post.length}`, 15000);
  const post2 = await entries();
  const fresh = post2.filter((id) => !post.includes(id));
  check(fresh.length >= 1, `post-reconnect claim acked with fresh wire id (${fresh.join(',')})`);

  // 5. Resync churn must not manufacture deploy desyncs.
  const desyncs = noise.filter((l) => /DEPLOY.*DESYNC/.test(l));
  const storms = noise.filter((l) => /zombie lane|[Ss]ession rejected/.test(l));
  check(desyncs.length === 0, `no DEPLOY DESYNC warns (${desyncs.length})`);
  check(storms.length === 0, `no storm signatures (${storms.length})`);
  for (const line of noise.slice(0, 8)) {console.log(`    noise: ${line}`);}
} finally {
  await closeClient(client);
  stack.down();
}
console.log(`\n${checkCount()} checks passed`);
