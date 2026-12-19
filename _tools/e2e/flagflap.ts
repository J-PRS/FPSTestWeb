/**
 * flagflap.ts - CTF flag-lane convergence across a silent-death flap.
 *
 *   E2E_GPU=1 bun _tools/e2e/flagflap.ts
 *
 * Every prior live proof ran in DM rooms - the flag lane (the objective
 * truth of CTF) only had wire-level netbot coverage. Bots play real CTF:
 * grabs/drops/caps churn the flag state through the blackout window, so
 * a reconnect that fails to re-converge flag truth shows up as FLAG
 * DESYNC warns in the post-rejoin audit. Verdicts mirror netheal: same
 * seat reclaimed, zero desyncs of any lane, zero storm signatures.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
import { check, checkCount } from './check.ts';

const noise: string[] = [];
const stack = await upStack();
const client = await launchClient(stack.clientUrl('&room=flagflap&mode=ctf&bots=8'));
client.page.on('console', (m) => {
  const t = m.text();
  if (/DESYNC|contract violation|zombie lane|[Ss]ession rejected/.test(t)) {noise.push(t.slice(0, 260));}
});

const statehashLine = async (): Promise<string> => {
  const dump = await client.test<string>(`t.diag()`);
  return (dump.match(/statehash:[^\n]*/) ?? ['<missing>'])[0];
};
const counter = (line: string, key: string): number => Number(line.match(new RegExp(key + '=(\\d+)'))?.[1] ?? -1);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.world.remotePlayers.entities.size >= 1`, 30000);
  const id1 = await client.test<string>(`t.networkManager.localPlayerId`);
  console.log(`  in ctf room as ${id1} - baseline soak 15s (bots churn flag state)`);
  await sleep(15000);
  const before = await statehashLine();
  console.log(`  baseline  ${before}`);
  check(counter(before, 'chk') > 0, `baseline audit live (chk=${counter(before, 'chk')})`);

  await client.test(`t.networkManager['ws'].disconnect()`);
  console.log('  lane killed silently - waiting for watchdog + outer reconnect');
  await client.waitFor(`!t.networkManager.isConnected()`, 30000);
  await client.waitFor(
    `t.networkManager.isConnected() && t.networkManager.localPlayerId === '${id1}'`,
    45000,
  );
  const id2 = await client.test<string>(`t.networkManager.localPlayerId`);
  check(id1 === id2, `seat reclaimed after silent death (${id1} -> ${id2})`);

  console.log('  rejoined - post-flap soak 20s with flags in play');
  await sleep(20000);
  const after = await statehashLine();
  console.log(`  post-heal ${after}`);
  check(counter(after, 'chk') > counter(before, 'chk'),
    `audit kept checking post-rejoin (chk ${counter(before, 'chk')} -> ${counter(after, 'chk')})`);
  check(counter(after, 'desync') === 0, `zero persistent desyncs (desync=${counter(after, 'desync')})`);

  const zombies = noise.filter((l) => /zombie lane/.test(l));
  const rejects = noise.filter((l) => /[Ss]ession rejected/.test(l));
  const desyncs = noise.filter((l) => /DESYNC/.test(l));
  const flagDesyncs = desyncs.filter((l) => /FLAG/i.test(l));
  check(zombies.length === 0, `no zombie lane adoptions (${zombies.length})`);
  check(rejects.length === 0, `no session rejections (${rejects.length})`);
  check(desyncs.length === 0, `no DESYNC warns of any lane (${desyncs.length}, flag=${flagDesyncs.length})`);
  for (const line of noise.slice(0, 8)) {console.log(`    noise: ${line}`);}
} finally {
  await closeClient(client);
  stack.down();
}
console.log(`\n${checkCount()} checks passed`);
