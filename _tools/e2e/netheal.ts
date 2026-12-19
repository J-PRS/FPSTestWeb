/**
 * netheal.ts - silent-death recovery + statehash heal E2E proof.
 *
 *   E2E_GPU=1 bun _tools/e2e/netheal.ts [--secs 15]
 *
 * Repro of the 2026-12-18 production dump: a real client in a bot room
 * gets its lane killed UNDERNEATH the manager (WorkerTransport.disconnect
 * fires no onDisconnect - the exact silent-death signature). The silence
 * watchdog must detect it, the outer reconnect must land exactly one new
 * lane on the SAME seat (no identity churn, no zombie adoption, no
 * session rejection), and the post-rejoin statehash audit must run clean:
 * zero persistent DESYNC warns, zero contract violations.
 *
 * Vacuous-pass guards mirror desyncsoak: the audit must actually have
 * checked post-rejoin, and the lane must be live at the end.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
import { check, checkCount } from './check.ts';

const arg = (name: string, dflt: string): string =>
  process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1]! : dflt;
const SECS = Number(arg('secs', '15'));

const noise: string[] = [];
const stack = await upStack();
const client = await launchClient(stack.clientUrl('&room=netheal&bots=6'));
client.page.on('console', (m) => {
  const t = m.text();
  if (/DESYNC|contract violation|zombie lane|[Ss]ession rejected/.test(t)) {noise.push(t.slice(0, 260));}
});

const statehashLine = async (): Promise<string> => {
  const dump = await client.test<string>(`t.diag()`);
  return (dump.match(/statehash:[^\n]*/) ?? ['<missing>'])[0];
};
const counter = (line: string, key: string): number => Number(line.match(new RegExp(`${key}=(\\d+)`))?.[1] ?? -1);

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.world.remotePlayers.entities.size >= 1`, 30000);
  const id1 = await client.test<string>(`t.networkManager.localPlayerId`);
  console.log(`  in room as ${id1} - baseline soak ${SECS}s`);
  await new Promise((r) => setTimeout(r, SECS * 1000));
  const before = await statehashLine();
  console.log(`  baseline  ${before}`);
  check(counter(before, 'chk') > 0, `baseline audit live (chk=${counter(before, 'chk')})`);

  // Silent death: the lane dies underneath the manager - no close frame,
  // no onDisconnect, exactly the production contract violation. The dump
  // detox path is the watchdog + outer reconnect, not anything we trigger.
  await client.test(`t.networkManager['ws'].disconnect()`);
  console.log('  lane killed silently - waiting for watchdog detection + outer reconnect');

  // Detection must come first: isConnected() is still true right after the
  // kill (that IS the silent-death signature), so a connected+same-id wait
  // would pass vacuously before any recovery happened.
  await client.waitFor(`!t.networkManager.isConnected()`, 30000);
  console.log('  watchdog saw the drop - waiting for the outer reconnect');
  await client.waitFor(
    `t.networkManager.isConnected() && t.networkManager.localPlayerId === '${id1}'`,
    45000,
  );
  const id2 = await client.test<string>(`t.networkManager.localPlayerId`);
  check(id1 === id2, `seat reclaimed after silent death (${id1} -> ${id2})`);

  // Post-rejoin: 5s statehash warmup + several audit cycles must pass
  // before the verdict means anything.
  console.log(`  rejoined - post-heal soak ${SECS + 10}s`);
  await new Promise((r) => setTimeout(r, (SECS + 10) * 1000));
  const after = await statehashLine();
  console.log(`  post-heal ${after}`);
  check(counter(after, 'chk') > counter(before, 'chk'),
    `audit kept checking post-rejoin (chk ${counter(before, 'chk')} -> ${counter(after, 'chk')})`);
  check(counter(after, 'desync') === 0, `zero persistent desyncs (desync=${counter(after, 'desync')})`);

  const seq0 = await client.test<number>(`t.networkManager.lastTickSeq`);
  await new Promise((r) => setTimeout(r, 2000));
  const seq1 = await client.test<number>(`t.networkManager.lastTickSeq`);
  check(seq1 > seq0, `tick stream live at end (${seq0} -> ${seq1})`);

  // The storm signatures from the production dump, verbatim: parallel-lane
  // zombie adoption, join fight rejections, transport contract violations.
  // Persistent desync lines fail on their own; the rest must never print.
  const zombies = noise.filter((l) => /zombie lane/.test(l));
  const rejects = noise.filter((l) => /[Ss]ession rejected/.test(l));
  const desyncs = noise.filter((l) => /DESYNC/.test(l));
  check(zombies.length === 0, `no zombie lane adoptions (${zombies.length})`);
  check(rejects.length === 0, `no session rejections (${rejects.length})`);
  check(desyncs.length === 0, `no DESYNC warns (${desyncs.length})`);
  for (const line of noise.slice(0, 8)) {console.log(`    noise: ${line}`);}
} finally {
  await closeClient(client);
  stack.down();
}
console.log(`\n${checkCount()} checks passed`);
