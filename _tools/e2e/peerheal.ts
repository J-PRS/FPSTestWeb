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
const a = await launchClient(stack.clientUrl(`&room=${room}&bots=0`));
await a.waitFor(`t.networkManager && t.networkManager.isConnected()`, 45000);
// noReap: the launch-time chrome reaper would otherwise kill the
// victim's browser - the reaper matches every puppeteer-chrome on the box.
const b = await launchClient(stack.clientUrl(`&room=${room}&bots=0`), { noReap: true });
a.page.on('error', (e) => console.log(`  [VICTIM PAGE CRASH] ${e.message}`));
b.page.on('error', (e) => console.log(`  [WITNESS PAGE CRASH] ${e.message}`));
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
    // Deletion-path conviction: capture exactly who retires the victim's
    // row - playerLeft wire, mirror-heal, or anything else.
    window.__peerDeletes = [];
    const nm = t.networkManager;
    const origDelete = nm.remoteDelete.bind(nm);
    nm.remoteDelete = (id) => {
      window.__peerDeletes.push({ id, ms: performance.now(), stack: (new Error()).stack?.split('\\n').slice(1, 6).join(' | ') });
      return origDelete(id);
    };
    // remoteReset (gameState roster reseed) is the third deletion path -
    // capture when it fires and whether the victim survived the reseed.
    window.__peerResets = [];
    const origReset = nm.remoteReset.bind(nm);
    nm.remoteReset = (players) => {
      window.__peerResets.push({ ms: performance.now(), rows: (players ?? []).length, victimIn: (players ?? []).some((p) => p.id === '${idA}') });
      return origReset(players);
    };
    // Definitive conviction: patch the roster Map instance itself - every
    // delete/clear is captured with a stack no matter which path fires it.
    window.__peerMapOps = [];
    const rosterMap = nm.getPlayers();
    const origMapDelete = rosterMap.delete.bind(rosterMap);
    const origMapClear = rosterMap.clear.bind(rosterMap);
    rosterMap.delete = (id) => {
      window.__peerMapOps.push({ op: 'delete', id, ms: performance.now(), stack: (new Error()).stack?.split('\\n').slice(1, 8).join(' | ') });
      return origMapDelete(id);
    };
    rosterMap.clear = () => {
      window.__peerMapOps.push({ op: 'clear', ms: performance.now(), stack: (new Error()).stack?.split('\\n').slice(1, 8).join(' | ') });
      return origMapClear();
    };
    const rows = () => t.networkManager.getPlayers();
    window.__peerTimer = setInterval(() => {
      const r = rows().get('${idA}');
      let rowless = 0;
      for (const id of t.world.remotePlayers.entities.keys()) { if (!rows().has(id)) { rowless++; } }
      window.__peerSamples.push({
        ms: performance.now(),
        roster: !!r,
        dead: r ? !!r.isDead : null,
        stale: r ? r.stale === true : null,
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

  const samples = await b.test<{ roster: boolean; dead: boolean | null; stale: boolean | null; entities: number; rowless: number }[]>(`(() => {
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
  // Transition analysis: WHEN did the row vanish, and what flanked it -
  // one clustered window inside the blackout reads as the grace echo
  // pause; scattered or post-rejoin loss reads as heal churn.
  const t0 = samples[0]?.ms ?? 0;
  const fmt = (ms: number): string => `${((ms - t0) / 1000).toFixed(1)}s`;
  let cur: { start: number; end: number; dead: string } | null = null;
  const windows: string[] = [];
  for (const s of samples) {
    if (!s.roster && !cur) {cur = { start: s.ms, end: s.ms, dead: '?' };}
    else if (!s.roster && cur) {cur.end = s.ms;}
    else if (s.roster && cur) {windows.push(`${fmt(cur.start)}..${fmt(cur.end)} rejoin-dead=${s.dead}`); cur = null;}
  }
  if (cur) {windows.push(`${fmt(cur.start)}..end`);}
  console.log(`  roster-missing windows: ${windows.length ? windows.join(' | ') : 'none'}`);
  // Who retired the row - the deletion-path conviction evidence.
  const deletes = await b.test<{ id: string; ms: number; stack?: string }[]>(`window.__peerDeletes ?? []`);
  for (const d of deletes) {
    console.log(`  remoteDelete ${d.id.slice(0, 12)} at ${fmt(d.ms)}: ${d.stack ?? '<no stack>'}`);
  }
  const resets = await b.test<{ ms: number; rows: number; victimIn: boolean }[]>(`window.__peerResets ?? []`);
  for (const r of resets) {
    console.log(`  remoteReset at ${fmt(r.ms)}: rows=${r.rows} victimIn=${r.victimIn}`);
  }
  const mapOps = await b.test<{ op: string; id?: string; ms: number; stack?: string }[]>(`window.__peerMapOps ?? []`);
  for (const op of mapOps) {
    console.log(`  map.${op.op} ${op.id?.slice(0, 14) ?? ''} at ${fmt(op.ms)}: ${op.stack ?? '<no stack>'}`);
  }
  if (windows.length > 0 && mapOps.length === 0) {
    console.log('  NOTE: row vanished with zero map mutations - the measurement itself is suspect');
  }
  const deadTrue = samples.filter((s) => s.roster && s.dead === true).length;
  const deadFalse = samples.filter((s) => s.roster && s.dead === false).length;
  console.log(`  roster dead-state distribution: dead=${deadTrue} alive=${deadFalse}`);
  // Convicted mechanism (2026-12-19, map-level instrumentation below):
  // the vanish was never the mirror-heal - zero remoteDelete/remoteReset
  // calls fire. The client phantom sweep (remotes.ts) read deliberate
  // silence as abandonment: grace seats were excluded from tick records
  // entirely, so 4s after the records paused the witness reaped the row.
  // The fix is wire honesty, not a bigger leash: grace seats now ride the
  // stale-heartbeat cadence (posAt/health keep converging) and declare
  // the stale bit at grace entry; the sweep honors declared silence with
  // a leash past the reclaim grace. Zero windows is the correct state.
  const finalRoster = samples[samples.length - 1];
  check(finalRoster?.roster === true, `victim roster row restored post-readmission (final state roster=${finalRoster?.roster})`);
  check(windows.length === 0, `roster never vanishes witness-side - continuity is total (${windows.length} windows)`);
  check(entitylessLive.length === 0, `live victim always held an entity on witness (${entitylessLive.length}/${samples.length} violations)`);
  // Declared-silence semantics end-to-end: the grace park must SHOW as
  // declared stale at least once (the mechanism actually fired - a probe
  // that never sees stale=true proves nothing about the lift), and the
  // final soak must be fully lifted: grace is the never-claiming probe
  // victim's only stale source, so a stuck bit means the playerStale
  // false edge never fired or was dropped.
  const staleSeen = samples.filter((x) => x.roster && x.stale === true).length;
  check(staleSeen > 0, `stale declaration observed witness-side during flap (${staleSeen} samples)`);
  const tail = samples.slice(-16);
  const tailStale = tail.filter((x) => x.roster && x.stale === true).length;
  check(tailStale === 0, `stale bit fully lifted post-reclaim (${tailStale}/${tail.length} tail samples still stale)`);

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
