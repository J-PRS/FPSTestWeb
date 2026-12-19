/**
 * specflap.ts - SESSION_CONTINUITY spec conformance proof (R1/R2/R4), v2.
 *
 *   E2E_GPU=1 bun _tools/e2e/specflap.ts
 *
 * The spec's observable verdicts, measured across real silent-death flaps.
 * Two phases because combat noise and stillness measurements exclude each
 * other:
 *
 *   Phase A (bots=6): R1/R4 world-continuity verdicts + the entity/roster
 *     convergence invariant. v1's raw census check was noise-dominated by
 *     death windows (dead rows legitimately have no entity) - the real
 *     invariant is point-in-time: every LIVE roster row holds an entity
 *     and every entity holds a row.
 *   Phase B (bots=0): R2 position continuity within meters - zero combat
 *     knockback noise, any drift across the blackout is the reconnect
 *     mechanic itself. Input watermark continuity measured in both.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
import { check, checkCount } from './check.ts';

const specLines: string[] = [];
const stack = await upStack();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const wireCapture = (client: Awaited<ReturnType<typeof launchClient>>): void => {
  client.page.on('console', (m) => {
    const t = m.text();
    if (/Terrain swapped|joinCompile fired|Player joined:|zombie lane|[Ss]ession rejected|DESYNC/.test(t)) {
      specLines.push(t.slice(0, 220));
    }
  });
};

// ---- Phase A: bot room, world-continuity verdicts -----------------------
console.log('phase A: bot room - R1/R4 + entity/roster invariant');
const clientA = await launchClient(stack.clientUrl('&room=specflapa&bots=6'));
wireCapture(clientA);
try {
  await clientA.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await clientA.waitFor(`t.world.remotePlayers.entities.size >= 1`, 30000);
  const id1 = await clientA.test<string>(`t.networkManager.localPlayerId`);
  console.log(`  in room as ${id1} - settling 12s`);
  await sleep(12000);
  specLines.length = 0;

  await clientA.test(`t.networkManager['ws'].disconnect()`);
  console.log('  lane killed silently - waiting for watchdog + outer reconnect');
  await clientA.waitFor(`!t.networkManager.isConnected()`, 30000);
  await clientA.waitFor(
    `t.networkManager.isConnected() && t.networkManager.localPlayerId === '${id1}'`,
    45000,
  );
  check(true, `seat reclaimed (${id1})`);
  console.log('  rejoined - post-flap soak 18s');
  await sleep(18000);

  // The convergence invariant, point-in-time: live remote roster rows vs
  // rendered entities, both directions, with the diverged members named.
  const inv = await clientA.test<{
    liveRows: string[]; entityIds: string[]; rowlessEntities: string[];
    entitylessRows: { id: string; isDead: boolean; health: number; status: number }[];
    rosterSize: number;
  }>(`(() => {
    const rows = t.networkManager.getPlayers();
    const local = t.networkManager.localPlayerId;
    const liveRows = [];
    const rowDetail = new Map();
    for (const [id, r] of rows) {
      if (id === local) { continue; }
      rowDetail.set(id, { isDead: !!r.isDead, health: r.health, status: r.status ?? 0 });
      if (!r.isDead) { liveRows.push(id); }
    }
    const entityIds = [...t.world.remotePlayers.entities.keys()];
    const entitySet = new Set(entityIds);
    const entitylessRows = liveRows.filter((id) => !entitySet.has(id))
      .map((id) => ({ id, ...rowDetail.get(id) }));
    const rowlessEntities = entityIds.filter((id) => !rows.has(id));
    return { liveRows, entityIds, rowlessEntities, entitylessRows, rosterSize: rows.size - 1 };
  })()`);
  console.log(`  invariant: roster=${inv.rosterSize} live=${inv.liveRows.length} entities=${inv.entityIds.length} entitylessRows=${inv.entitylessRows.length} rowlessEntities=${inv.rowlessEntities.length}`);
  for (const r of inv.entitylessRows) {console.log(`    entityless row: ${r.id} dead=${r.isDead} hp=${r.health} status=${r.status}`);}
  for (const id of inv.rowlessEntities) {console.log(`    rowless entity: ${id}`);}
  check(inv.entitylessRows.length === 0, `every live roster row holds an entity (${inv.entitylessRows.length} missing)`);
  check(inv.rowlessEntities.length === 0, `every entity holds a roster row (${inv.rowlessEntities.length} orphans)`);

  const swaps = specLines.filter((l) => /Terrain swapped/.test(l));
  const compiles = specLines.filter((l) => /joinCompile fired/.test(l));
  check(swaps.length === 0, `R1: zero Terrain swapped post-flap (${swaps.length})`);
  check(compiles.length === 0, `R1: zero joinCompile post-flap (${compiles.length})`);
  const joins = specLines.filter((l) => /Player joined:/.test(l));
  const ownRejoins = joins.filter((l) => l.includes(id1));
  check(ownRejoins.length === 0, `R4: own seat never re-joins (${ownRejoins.length}, total joins post-flap=${joins.length})`);
  const zombies = specLines.filter((l) => /zombie lane/.test(l));
  const rejects = specLines.filter((l) => /[Ss]ession rejected/.test(l));
  const desyncs = specLines.filter((l) => /DESYNC/.test(l));
  check(zombies.length === 0, `no zombie lane adoptions (${zombies.length})`);
  check(rejects.length === 0, `no session rejections (${rejects.length})`);
  check(desyncs.length === 0, `no DESYNC warns (${desyncs.length})`);
  for (const line of desyncs.slice(0, 4)) {console.log(`    desync: ${line}`);}
} finally {
  await closeClient(clientA);
}

// ---- Phase B: botless room, position/input continuity -------------------
console.log('phase B: botless room - R2 position/input continuity');
const clientB = await launchClient(stack.clientUrl('&room=specflapb&bots=0'));
wireCapture(clientB);
try {
  await clientB.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  const id1 = await clientB.test<string>(`t.networkManager.localPlayerId`);
  console.log(`  in room as ${id1} - settling 8s`);
  await sleep(8000);

  // Input volume, then a verified stillness window: the server sim must be
  // at rest before the kill, or blackout drift is physics, not the bug.
  await clientB.page.keyboard.down('KeyW');
  await sleep(1500);
  await clientB.page.keyboard.up('KeyW');
  await sleep(2500);
  const ack1 = await clientB.test<number>(`t.networkManager.maxInputAck ?? -1`);
  check(ack1 > 0, `baseline input pipeline live (maxInputAck=${ack1})`);
  const pos1 = await clientB.test<{ x: number; y: number; z: number }>(`({ x: t.player.pos.x, y: t.player.pos.y, z: t.player.pos.z })`);
  await sleep(1500);
  const pos1b = await clientB.test<{ x: number; y: number; z: number }>(`({ x: t.player.pos.x, y: t.player.pos.y, z: t.player.pos.z })`);
  const restDrift = Math.hypot(pos1b.x - pos1.x, pos1b.z - pos1.z);
  console.log(`  baseline pos=(${pos1.x.toFixed(1)},${pos1.y.toFixed(1)},${pos1.z.toFixed(1)}) restDrift1.5s=${restDrift.toFixed(2)}m ack=${ack1}`);
  check(restDrift < 1, `player verifiably at rest pre-kill (drift=${restDrift.toFixed(2)}m)`);

  await clientB.test(`t.networkManager['ws'].disconnect()`);
  console.log('  lane killed silently - waiting for reclaim');
  await clientB.waitFor(`!t.networkManager.isConnected()`, 30000);
  await clientB.waitFor(
    `t.networkManager.isConnected() && t.networkManager.localPlayerId === '${id1}'`,
    45000,
  );
  console.log('  rejoined - post-flap soak 10s');
  await sleep(10000);

  const pos2 = await clientB.test<{ x: number; y: number; z: number }>(`({ x: t.player.pos.x, y: t.player.pos.y, z: t.player.pos.z })`);
  const ack2 = await clientB.test<number>(`t.networkManager.maxInputAck ?? -1`);
  const drift = Math.hypot(pos2.x - pos1.x, pos2.z - pos1.z);
  console.log(`  post-flap pos=(${pos2.x.toFixed(1)},${pos2.y.toFixed(1)},${pos2.z.toFixed(1)}) drift=${drift.toFixed(2)}m ack=${ack2}`);
  check(drift < 2, `R2: position continuity across flap (drift=${drift.toFixed(2)}m)`);
  check(ack2 >= ack1, `R2: input watermark continuous (${ack1} -> ${ack2})`);
} finally {
  await closeClient(clientB);
  stack.down();
}
console.log(`\n${checkCount()} checks passed`);
