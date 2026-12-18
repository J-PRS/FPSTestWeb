/**
 * stormheal.ts - reconnect-storm conformance proof.
 *
 *   E2E_GPU=1 bun _tools/e2e/stormheal.ts
 *
 * netheal proves ONE silent-death cycle. The 2026-12-18 dump's disaster
 * needed the storm: kills landing while recovery dials were still in
 * flight, manufacturing zombie lanes that got adopted next to their live
 * replacements (Connected x2, session rejected x2, three identities in
 * 10s). The connect-generation guard exists to make that impossible.
 * This probe fires THREE silent kills in rapid succession - the second
 * and third timed into the recovery window, where redials are still
 * resolving - and asserts the invariant the dump violated:
 *
 *   exactly one session, on the SAME seat, with zero zombie adoptions,
 *   zero session rejections, and a clean statehash audit at the end.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
import { check, checkCount } from './check.ts';

const noise: string[] = [];
const stack = await upStack();
const client = await launchClient(stack.clientUrl('&room=stormheal&bots=4'));
client.page.on('console', (m) => {
  const t = m.text();
  if (/DESYNC|contract violation|zombie|[Ss]ession rejected|already connected/.test(t)) {noise.push(t.slice(0, 260));}
});

const kill = async (): Promise<void> => {
  await client.test(`t.networkManager['ws']?.disconnect()`);
};

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.world.remotePlayers.entities.size >= 1`, 30000);
  const id1 = await client.test<string>(`t.networkManager.localPlayerId`);
  console.log(`  in room as ${id1} - storm: 3 kills into the recovery windows`);

  // Kill 1: clean silent death. Kill 2 lands while the watchdog/outer
  // reconnect is mid-flight - the exact zombie-manufacturing window.
  await kill();
  await client.waitFor(`!t.networkManager.isConnected()`, 30000);
  console.log('  kill 1 detected - kill 2 into the redial window');
  await new Promise((r) => setTimeout(r, 1500));
  await kill();
  // Let recovery get partway, then kill 3 - doubling the in-flight
  // dial pressure the generation guard exists to reject.
  await new Promise((r) => setTimeout(r, 4000));
  await kill();
  console.log('  kill 3 fired - waiting for the dust to settle on ONE session');

  await client.waitFor(
    `t.networkManager.isConnected() && t.networkManager.localPlayerId === '${id1}'`,
    60000,
  );
  const id2 = await client.test<string>(`t.networkManager.localPlayerId`);
  check(id1 === id2, `same seat after the storm (${id1} -> ${id2})`);

  // Post-storm audit must come back clean: warmup plus several cycles.
  await new Promise((r) => setTimeout(r, 15000));
  const dump = await client.test<string>(`t.diag()`);
  const line = (dump.match(/statehash:[^\n]*/) ?? ['<missing>'])[0];
  console.log(`  post-storm ${line}`);
  const desync = Number(line.match(/desync=(\d+)/)?.[1] ?? -1);
  check(desync === 0, `zero persistent desyncs post-storm (desync=${desync})`);

  const seq0 = await client.test<number>(`t.networkManager.lastTickSeq`);
  await new Promise((r) => setTimeout(r, 2000));
  const seq1 = await client.test<number>(`t.networkManager.lastTickSeq`);
  check(seq1 > seq0, `tick stream live at end (${seq0} -> ${seq1})`);

  const zombies = noise.filter((l) => /zombie/.test(l));
  const rejects = noise.filter((l) => /[Ss]ession rejected|already connected/.test(l));
  const desyncs = noise.filter((l) => /DESYNC/.test(l));
  check(zombies.length === 0, `no zombie lane adoptions (${zombies.length})`);
  check(rejects.length === 0, `no session rejections (${rejects.length})`);
  check(desyncs.length === 0, `no DESYNC warns (${desyncs.length})`);
  for (const line2 of noise.slice(0, 8)) {console.log(`    noise: ${line2}`);}
} finally {
  await closeClient(client);
  stack.down();
}
console.log(`\n${checkCount()} checks passed`);
