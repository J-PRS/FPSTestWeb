/**
 * peerheal.ts - the WITNESS proof: multiplayer convergence from the other side.
 *
 *   E2E_GPU=1 bun _tools/e2e/peerheal.ts
 *
 * Every prior live proof is single-client: the victim's own recovery.
 * But the multiplayer correctness property is what the BYSTANDER sees:
 * when client A's lane dies silently and reclaims its seat, client B's
 * view of A must stay continuous - never duplicated (split-brain), never
 * spuriously reaped (R4: no re-joins for extant ids), never orphaned
 * from its roster row. A page-side sampler on B records A's
 * roster/entity state every 250ms across the whole flap, so even
 * transient one-tick violations are caught.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
import { check, checkCount } from './check.ts';

const noiseA: string[] = [];
const noiseB: string[] = [];
const stack = await upStack();
const room = `peerheal${Math.floor(Math.random() * 10000)}`;
// Sequential staggered boot: two simultaneous GPU-heavy game boots crash
// the renderer at navigation on this contended box (convicted 2026-12-18:
// 4/4 simultaneous-boot peerheal runs died in page.goto with zero wt
// sessions in the netlog - resource contention, not the wt close shape).
const a = await launchClient(stack.clientUrl(`&room=${room}&bots=4`));
await a.waitFor(`t.networkManager && t.networkManager.isConnected()`, 45000);
const b = await launchClient(stack.clientUrl(`&room=${room}&bots=4`));
for (const [c, noise] of [[a, noiseA], [b, noiseB]] as const) {
  c.page.on('console', (m) => {
    const t = m.text();
    if (/DESYNC|contract violation|zombie lane|[Ss]ession rejected/.test(t)) {noise.push(t.slice(0, 260));}
  });
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const statehashLine = async (c: typeof a): Promise<string> => {
  const dump = await c.test<string>(`t.diag()`);
  return (dump.match(/statehash:[^\n]*/) ?? ['<missing>'])[0];
};

try {
  await b.waitFor(`t.networkManager && t.networkManager.isConnected()`, 45000);
  const idA = await a.test<string>(`t.networkManager.localPlayerId`);
  const idB = await b.test<string>(`t.networkManager.localPlayerId`);
  check(idA !== idB, `two distinct clients in one room (${idA} / ${idB})`);
  // B must actually see A before the flap - else every later check is vacuous.
  await b.waitFor(`t.networkManager.getPlayers().has('${idA}')`, 20000);
  await b.waitFor(`t.world.remotePlayers.entities.has('${idA}')`, 20000);
  console.log(`  room ${room}: victim=${idA} witness=${idB} - witness sees victim, starting sampler`);

  // Page-side sampler on B: roster/entity state of A every 250ms. The
  // entity-count series catches duplication (2) and spurious reaps
  // (0 while the roster row is live); the roster series catches the
  // seat vanishing witness-side.
  await b.test(`(() => {
    window.__peerSamples = [];
    const rows = () => t.networkManager.getPlayers();
    window.__peerTimer = setInterval(() => {
      const r = rows().get('${idA}');
      let rowless = 0;
      for (const id of t.world.remotePlayers.entities.keys()) { if (!rows().has(id)) { rowless++; } }
      window.__peerSamples.push({
        ms: performance.now(),
        roster: !!r,
        dead: r ? !!r.isDead : null,
        entities: t.world.remotePlayers.entities.has('${idA}') ? 1 : 0,
        rowless,
      });
    }, 250);
    return true;
  })()`);

  console.log('  baseline soak 10s');
  await sleep(10000);
  await a.test(`t.networkManager['ws'].disconnect()`);
  console.log('  victim lane killed silently - witness sampling through the blackout');
  await a.waitFor(`!t.networkManager.isConnected()`, 30000);
  await a.waitFor(
    `t.networkManager.isConnected() && t.networkManager.localPlayerId === '${idA}'`,
    45000,
  );
  const idA2 = await a.test<string>(`t.networkManager.localPlayerId`);
  check(idA === idA2, `victim reclaimed same seat (${idA} -> ${idA2})`);
  console.log('  victim rejoined - post-flap soak 12s');
  await sleep(12000);

  const samples = await b.test<{ roster: boolean; dead: boolean | null; entities: number; rowless: number }[]>(`(() => {
    clearInterval(window.__peerTimer);
    return window.__peerSamples;
  })()`);
  check(samples.length > 100, `sampler gathered real volume (${samples.length} samples)`);
  // Split-brain witness-side = phantom entities with no roster row
  // (the flap manufacturing ghosts) or the victim's row vanishing.
  const phantomSamples = samples.filter((s) => s.rowless > 0);
  const rosterMissing = samples.filter((s) => !s.roster);
  const entitylessLive = samples.filter((s) => s.roster && s.dead === false && s.entities === 0);
  check(phantomSamples.length === 0, `witness never held rowless phantom entities (${phantomSamples.length}/${samples.length} samples)`);
  check(rosterMissing.length === 0, `victim roster row continuous on witness (${rosterMissing.length}/${samples.length} missing)`);
  check(entitylessLive.length === 0, `live victim always held an entity on witness (${entitylessLive.length}/${samples.length} violations)`);

  const lineA = await statehashLine(a);
  const lineB = await statehashLine(b);
  console.log(`  victim   ${lineA}`);
  console.log(`  witness  ${lineB}`);
  check(/desync=0/.test(lineA), `victim audit clean`);
  check(/desync=0/.test(lineB), `witness audit clean`);
  const desyncsA = noiseA.filter((l) => /DESYNC/.test(l));
  const desyncsB = noiseB.filter((l) => /DESYNC/.test(l));
  const stormsA = noiseA.filter((l) => /zombie lane|[Ss]ession rejected/.test(l));
  check(desyncsA.length === 0, `zero DESYNC warns victim-side (${desyncsA.length})`);
  check(desyncsB.length === 0, `zero DESYNC warns witness-side (${desyncsB.length})`);
  check(stormsA.length === 0, `zero storm signatures (${stormsA.length})`);
  for (const line of [...noiseA.slice(0, 3), ...noiseB.slice(0, 3)]) {console.log(`    noise: ${line}`);}
} finally {
  await closeClient(a);
  await closeClient(b);
  stack.down();
}
console.log(`\n${checkCount()} checks passed`);
