/**
 * victimcensus.ts - clean-session victimhit conviction measurement.
 *
 *   E2E_GPU=1 bun _tools/e2e/victimcensus.ts [--secs 150]
 *
 * The 2026-12-18 production dump showed victimhit blast attribution
 * convicting shells absurdly far past the blast (avg excess 19m, worst
 * 78m, 7/7 blast hits >2m) - but half that session was a 70s network
 * blackout, so the rows may be pure churn noise. With the reconnect
 * storm closed (netheal.ts 8/8), this probe measures the same census in
 * a CLEAN session: autopilot client in a bot room on an isolated stack,
 * victimhit-big warns + the vh census rows read at the end.
 *
 * Verdict shape: count rows by class (shell-exact, blast within legit
 * gap, blast excess >2m, noshell). A clean session convicting blast hits
 * metres past the rewind budget is a real hit-reg bug; rows collapsing
 * to noise-level means the dump was blackout fallout and the class
 * closes as not-a-bug.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const arg = (name: string, dflt: string): string =>
  process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1]! : dflt;
const SECS = Number(arg('secs', '150'));

const warns: string[] = [];
const stack = await upStack();
const client = await launchClient(stack.clientUrl('&room=victimcensus&bots=14&autopilot=1'));
client.page.on('console', (m) => {
  const t = m.text();
  if (t.includes('victimhit-big') || t.includes('exact-miss')) {warns.push(t.slice(0, 240));}
});

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.world.remotePlayers.entities.size >= 1`, 30000);
  console.log(`  in combat - soaking ${SECS}s (autopilot, 14 bots)`);
  await new Promise((r) => setTimeout(r, SECS * 1000));

  // Combat-volume evidence first: rows=0 means nothing unless the local
  // seat actually took fire. deaths/hp prove the census population exists.
  const volume = await client.test<{ health: number; dead: boolean }>(
    `({ hp: t.player.health, dead: t.player.isDead })`,
  );
  let rows: { d: number; shooter: string; wt?: number; bd?: number; gd?: number; src?: string; q?: boolean }[] = [];
  let importErr = '';
  try {
    rows = await client.test<typeof rows>(`((async () => { const m = await import('/src/game/parity.ts'); return m.victimHitProx ?? []; })())`);
  } catch (e) {
    importErr = String(e).slice(0, 140);
  }
  console.log(`  volume: hp=${volume.health} dead=${volume.dead} importErr=${importErr || '-'}`);

  // The lane must have been alive for the census to mean anything.
  const seq = await client.test<number>(`t.networkManager.lastTickSeq`);
  console.log(`  end-of-soak tickSeq=${seq} rows=${rows.length} warns=${warns.length}`);

  let shellExact = 0, blastOk = 0, blastExcess = 0, noshell = 0;
  for (const r of rows) {
    if (!Number.isFinite(r.d) || r.src === 'none' || r.src === 'corpse') {noshell += 1; continue;}
    if (r.d <= 2) {shellExact += 1; continue;}
    if (r.bd !== undefined) {
      // Legit gap: blast radius + victim motion inside the rewind window.
      // The parity module judges exact rows itself; here the raw census
      // split only needs the 2m conviction threshold the dump used.
      if (r.bd <= 2) {blastOk += 1;} else {blastExcess += 1;}
    } else if (r.d > 2) {blastExcess += 1;} else {blastOk += 1;}
  }
  console.log(`  census: shellExact=${shellExact} blastWithin2m=${blastOk} blastExcessGt2m=${blastExcess} noshell=${noshell} of ${rows.length}`);
  for (const w of warns.slice(0, 12)) {console.log(`    warn: ${w}`);}
  console.log(`VICTIMCENSUS ${JSON.stringify({ rows: rows.length, shellExact, blastOk, blastExcess, noshell, warns: warns.length, tickSeq: seq })}`);
  // Raw rows: bd (blast distance) vs wt/gd splits need the fields, the
  // flat census math can't apply the rewind budget - the rows can.
  console.log(`VHROWS ${JSON.stringify(rows)}`);
} finally {
  await closeClient(client);
  stack.down();
}
