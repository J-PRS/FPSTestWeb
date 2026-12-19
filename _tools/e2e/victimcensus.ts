/**
 * victimcensus.ts - clean-session victimhit conviction measurement.
 *
 *   E2E_GPU=1 bun _tools/e2e/victimcensus.ts [--secs 150] [--pinweap 15]
 *
 * The 2026-12-18 production dump showed victimhit blast attribution
 * convicting shells absurdly far past the blast (avg excess 19m, worst
 * 78m, 7/7 blast hits >2m) - but half that session was a 70s network
 * blackout, so the rows may be pure churn noise. With the reconnect
 * storm closed (netheal.ts 8/8), this probe measures the same census in
 * a CLEAN session: autopilot client in a bot room on an isolated stack,
 * victimhit-big warns + the vh census rows read at the end.
 *
 * Verdict shape: count only parity-judgeable rows and compare shell/blast
 * excess against base splash radius + server rewind gap. Stalled-frame and
 * lifecycle artifacts are census volume, never convictions. A clean session
 * convicting hits metres past that budget is a real hit-reg bug; rows
 * collapsing to noise-level means the dump was blackout/render-stall
 * fallout and the class closes as not-a-bug.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const arg = (name: string, dflt: string): string =>
  process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1]! : dflt;
const SECS = Number(arg('secs', '150'));
const PINWEAP = arg('pinweap', '');

const warns: string[] = [];
const stack = await upStack();
const client = await launchClient(stack.clientUrl(`&room=victimcensus&bots=14&autopilot=1&seekenemy=1&telemetry=deep&monitor=1${PINWEAP ? `&pinweap=${PINWEAP}` : ''}`));
client.page.on('console', (m) => {
  const t = m.text();
  if (t.includes('victimhit-big') || t.includes('exact-miss')) {warns.push(t.slice(0, 240));}
});
client.page.on('requestfailed', (r) => {
  console.error(`[reqfail] ${r.url().slice(0, 180)} ${r.failure()?.errorText ?? ''}`);
});

async function waitStep(label: string, expr: string, timeoutMs: number): Promise<void> {
  console.log(`  waiting: ${label}`);
  await client.waitFor(expr, timeoutMs);
  console.log(`  ready: ${label}`);
}

try {
  try {
    await waitStep('connected', `t.networkManager && t.networkManager.isConnected()`, 60000); // cold isolated dep-optimize can legitimately eat the old 30s before gameplay even starts
    await waitStep('botpilot', `window.__botpilot`, 15000); // otherwise rows=0 is harness silence, not a clean hitreg census
    await waitStep('remote victim population', `t.world.remotePlayers.size >= 1`, 30000);
  } catch (e) {
    console.error(`  startup failure serverLogTail=${JSON.stringify(stack.serverLog().slice(-4000))}`);
    throw e;
  }
  console.log(`  in combat - soaking ${SECS}s (autopilot, 14 bots)`);
  await new Promise((r) => setTimeout(r, SECS * 1000));

  // Combat-volume evidence first: rows=0 means nothing unless the local
  // seat actually took fire. deaths/hp prove the census population exists.
  const volume = await client.test<{ hp: number; dead: boolean; wireHits: Record<string, number>; hitTail: string; onHit: string }>(
    `((() => {
      const hits = window.__telemetry?.dump().hits ?? [];
      const local = t.networkManager.getLocalPlayerId();
      const wireHits = {
        total: hits.length,
        selfSplash: hits.filter((h) => h.shooter === h.target).length,
        localVictim: hits.filter((h) => h.target === local).length,
        remoteVictim: hits.filter((h) => h.target !== local && h.shooter !== h.target).length,
        lane: hits.filter((h) => h.lane !== undefined).length,
        serverMs: hits.filter((h) => h.serverMs !== undefined).length,
      };
      const hitTail = hits.slice(-12).map((h) => h.shooter + '>' + h.target + ':' + (h.lane ?? '-') + ':' + h.dmg).join(';');
      return { hp: t.player.health, dead: t.player.isDead, wireHits, hitTail, onHit: typeof t.networkManager.onPlayerHit };
    })())`,
  );
  let rows: { d: number; shooter: string; wt?: number; sa?: number; sm?: boolean; ep?: boolean; eh?: boolean; es?: number; ct?: number; cb?: number; td?: number; ro?: number; hl?: string; bd?: number; gd?: number; src?: string; q?: boolean; lane?: 'self' | 'remote'; vr?: number; judgeable?: boolean; sx?: number; bx?: number }[] = [];
  let importErr = '';
  try {
    // .ts is the module key Vite actually serves internally; importing the
    // source-authored .js alias evaluates a second parity module whose rows
    // are empty no matter how much combat the real instance measured.
    rows = await client.test<typeof rows>(`((async () => { const m = await import('/src/game/parity.ts'); return (m.victimHitProx ?? []).map((r) => ({ ...r, judgeable: m.victimhitJudgeable(r), sx: m.victimhitShellExcess(r), bx: m.victimhitBlastExcess(r) })); })())`);
  } catch (e) {
    importErr = String(e).slice(0, 140);
  }
  let scanLanes = '-';
  try {
    scanLanes = await client.test<string>(`((async () => { const m = await import('/src/game/parity.ts'); const p = m.parityProbes; return 'total=' + (p.victimScanTotal ?? 0) + ' laneYes=' + (p.victimScanLaneYes ?? 0) + ' laneNo=' + (p.victimScanLaneNo ?? 0); })())`);
  } catch { scanLanes = 'err'; }
  console.log(`  volume: hp=${volume.hp} dead=${volume.dead} onHit=${volume.onHit} wireHits=${JSON.stringify(volume.wireHits)} hitTail=${volume.hitTail} scanLanes=${scanLanes} importErr=${importErr || '-'}`);

  // The lane must have been alive for the census to mean anything.
  const seq = await client.test<number>(`t.networkManager.lastTickSeq`);
  console.log(`  end-of-soak tickSeq=${seq} rows=${rows.length} warns=${warns.length}`);

  let serverPaint: Record<string, number> = {};
  try {
    const metrics = await stack.serverMetrics();
    const rooms = (metrics.rooms ?? []) as { name?: string; health?: Record<string, number> }[];
    const health = rooms.find((r) => r.name === 'victimcensus')?.health ?? {};
    const keys = ['shot.paintedOnlyBirth', 'shot.payStrict', 'shot.paintRescueLive', 'shot.paintRescue', 'shot.strictWithheld', 'shot.strictWithheldRescued', 'shot.paintRefuseOwn', 'shot.paintRefuseUnlabeled', 'shot.paintRefuseOtherShot', 'shot.bodyRefuse', 'shot.latePay', 'shot.payBody', 'shot.payWake', 'shot.corpseStore', 'shot.corpseDirectPay', 'ghostTopUp', 'drop.ammoDry', 'drop.ammoDry.wt23'];
    serverPaint = Object.fromEntries(keys.map((k) => [k, health[k] ?? 0]));
  } catch { serverPaint = { metricsError: 1 }; }
  console.log(`  serverPaint ${JSON.stringify(serverPaint)}`);

  let monitorCounts: Record<string, number> = {};
  let monitorRing: unknown[] = [];
  try {
    const mon = await client.test<{ counts: Record<string, number>; ring: unknown[] }>(`window.__monitor ? window.__monitor.dump() : { counts: {}, ring: [] }`);
    monitorCounts = mon.counts;
    // High-volume drift/leash rows drown the rare causal rows. Snaps and
    // impossible motion are the convictions; keep those across the run.
    monitorRing = mon.ring.filter((r): boolean => {
      const k = (r as { kind?: string }).kind;
      return k === 'snap' || k === 'impossible-motion' || k === 'dup-hit';
    }).slice(-40);
  } catch { monitorCounts = { monitorError: 1 }; }
  console.log(`  monitor ${JSON.stringify(monitorCounts)}`);
  if (monitorRing.length > 0) {console.log(`  monitorRing ${JSON.stringify(monitorRing)}`);}

  // Shooter-side WYSIWYG proof: victimhit asks whether the server paid
  // ANY victim correctly; hitvis asks whether the exact shell the local
  // screen showed connecting echoed back. unpaid dmg-echo rows are the
  // non-negotiable painted-hit class.
  let hitvis = '-';
  let dmgEchoMisses: string[] = [];
  try {
    const lines = await client.test<string[]>(`window.__parityDump ? window.__parityDump() : []`);
    hitvis = lines.find((l) => l.includes('hitvis:')) ?? '-';
    dmgEchoMisses = lines.filter((l) => l.includes('parity-dmg-echo')).slice(-8);
  } catch { hitvis = 'err'; }
  console.log(`  hitvis ${hitvis}`);
  for (const row of dmgEchoMisses) {console.log(`  dmgEchoMiss ${row}`);}

  type Counts = { judgeable: number; shellWithin: number; shellExcess: number; blastWithin: number; blastExcess: number; noshell: number };
  const blankCounts = (): Counts => ({ judgeable: 0, shellWithin: 0, shellExcess: 0, blastWithin: 0, blastExcess: 0, noshell: 0 });
  const lanes = { self: blankCounts(), remote: blankCounts(), unknown: blankCounts() };
  let artifacts = 0, stalled = 0, visualOvershoot = 0, exactEpoch = 0;
  for (const r of rows) {
    if (r.eh === true) {exactEpoch += 1;}
    if (r.judgeable !== true) {
      artifacts += 1;
      if (r.q === true) {stalled += 1;}
      continue;
    }
    const c = lanes[r.lane ?? 'unknown'];
    c.judgeable += 1;
    if (!Number.isFinite(r.d) || r.d < 0) {c.noshell += 1; continue;}
    if (r.ro !== undefined && r.ro > 2 && (r.td ?? Number.POSITIVE_INFINITY) <= 2) {visualOvershoot += 1;}
    if ((r.sx ?? 0) > 2) {c.shellExcess += 1;} else {c.shellWithin += 1;}
    // Rendered-blast association is only a fallback when terminal truth
    // is missing. Crowded rooms contain several same-shooter blasts in
    // 500ms, so td-bearing rows must never let that weak association
    //  override the exact shell corpse.
    if (r.td === undefined && r.bx !== undefined) {
      if (r.bx > 2) {c.blastExcess += 1;} else {c.blastWithin += 1;}
    }
  }
  const self = lanes.self;
  console.log(`  census(self-victim): judgeable=${self.judgeable} shellWithinBudget=${self.shellWithin} shellExcessGt2m=${self.shellExcess} blastWithinBudget=${self.blastWithin} blastExcessGt2m=${self.blastExcess} noshell=${self.noshell} | remote-victim n=${lanes.remote.judgeable} shellExcess=${lanes.remote.shellExcess} blastExcess=${lanes.remote.blastExcess} noshell=${lanes.remote.noshell} | exactEpoch=${exactEpoch} artifacts=${artifacts} stalled=${stalled} visualOvershoot=${visualOvershoot} of ${rows.length}`);
  for (const w of warns.slice(0, 12)) {console.log(`    warn: ${w}`);}
  console.log(`VICTIMCENSUS ${JSON.stringify({ rows: rows.length, self, remote: lanes.remote, unknown: lanes.unknown, exactEpoch, artifacts, stalled, visualOvershoot, warns: warns.length, tickSeq: seq, serverPaint, monitorCounts, hitvis, dmgEchoMisses })}`);
  // Raw rows carry the exact/blast distances and the radius+rewind-adjusted
  // excess values; sx/bx are the conviction numbers, not the raw meters.
  console.log(`VHROWS ${JSON.stringify(rows)}`);
} finally {
  await closeClient(client);
  stack.down();
}
