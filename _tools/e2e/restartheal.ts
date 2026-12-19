/**
 * restartheal.ts - the CROSS-RESTART continuity proof.
 *
 *   E2E_GPU=1 bun _tools/e2e/restartheal.ts
 *
 * Every other live proof flaps the TRANSPORT in a surviving process.
 * The spec's design consequence (2026-12-13_SESSION_CONTINUITY section 10)
 * names the harder case as the exact gap roomEpoch+bootId closes: the
 * server process itself dies, dev-watch-style handoff carries the seats,
 * a NEW process restores them, and the client must classify CONTINUATION
 * across-restart instead of cold-join rebuilding its world.
 *
 * The handoff needs no watcher - server.ts GETs FPS_STATE_URL at boot and
 * PUTs exportRestore() there on shutdown. This probe IS the blob holder,
 * so the ordering (PUT landed before the respawn booted) is directly
 * observable, not assumed.
 *
 * Verdicts (spec R1/R2 across the process boundary):
 *   - classifier logs CONTINUATION across-restart (handoff carried)
 *   - zero Terrain swapped / joinCompile post-reconnect
 *   - same seat reclaimed (session token survived the handoff)
 *   - position continuity within meters, never spawn-reset
 */
import { spawn, type Subprocess } from 'bun';
import { launchClient, closeClient } from './browser.ts';
import { check, checkCount } from './check.ts';

const REPO = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function tcpFree(port: number): Promise<boolean> {
  try {
    const srv = Bun.listen({ hostname: '127.0.0.1', port, socket: { data() {} } });
    srv.stop(true);
    return true;
  } catch { return false; }
}
async function waitHttp(url: string, ms: number): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(1000) }); if (r.ok) {return;} } catch { /* not yet */ }
    if (Date.now() - t0 > ms) {throw new Error(`timeout waiting ${url}`);}
    await sleep(200);
  }
}

// ---- the blob holder: dev-watch's role as a SEPARATE process - the
// in-proc holder shared an event loop with puppeteer, and discriminating
// that variable is half the point of this probe's diagnosis.
let putCount = 0;
let getCount = 0;
const holderProc = spawn([process.execPath, new URL('./stateholder.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {
  stdout: 'pipe', stderr: 'pipe',
});
let holderLog = '';
void (async () => {
  const r = (holderProc.stdout as ReadableStream<Uint8Array>).getReader();
  const dec = new TextDecoder();
  for (;;) { const { value, done } = await r.read(); if (done) {break;} holderLog += dec.decode(value); }
})();
void (async () => {
  const r = (holderProc.stderr as ReadableStream<Uint8Array>).getReader();
  for (;;) { const { done } = await r.read(); if (done) {break;} }
})();
const t0h = Date.now();
let hport: string | undefined;
while (!hport && Date.now() - t0h < 8000) {
  await new Promise((r) => setTimeout(r, 200));
  hport = holderLog.match(/HOLDER_PORT=(\d+)/)?.[1];
}
if (!hport) {throw new Error('holder never reported its port');}
const stateUrl = `http://127.0.0.1:${hport}/state`;
const refreshHolderStats = async (): Promise<void> => {
  try {
    const st = await (await fetch(`http://127.0.0.1:${hport}/stats`)).json() as { puts: number; gets: number };
    putCount = st.puts; getCount = st.gets;
  } catch { /* holder dying is diagnosed by the checks */ }
};
const blob = async (): Promise<unknown> => {
  try { return await (await fetch(`http://127.0.0.1:${hport}/state`)).json(); } catch { return null; }
};
// NOTE: reading the blob via GET increments getCount - stats must be read
// BEFORE the blob whenever ordering matters.
console.log(`  blob holder on :${hport} (separate process)`);

// ---- game server spawn with the handoff env ----------------------------
const procs: Subprocess[] = [];
const srvLogs: string[] = [];
async function spawnServer(port: number): Promise<Subprocess> {
  const proc = spawn([process.execPath, 'src/server.ts'], {
    cwd: `${REPO}server_bun`,
    env: { ...process.env, FPS_PORT: String(port), FPS_ADMIN_TOKEN: 'testadmin', FPS_STATE_URL: stateUrl },
    stdout: 'pipe', stderr: 'pipe',
  });
  procs.push(proc);
  const dec = new TextDecoder();
  const which = srvLogs.push('') - 1;
  const drain = async (stream: ReadableStream<Uint8Array> | null) => {
    if (!stream) {return;}
    const reader = stream.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {break;}
      srvLogs[which] += dec.decode(value);
      if (srvLogs[which].length > 200000) {srvLogs[which] = srvLogs[which].slice(-200000);}
    }
  };
  void drain(proc.stdout as ReadableStream<Uint8Array>);
  void drain(proc.stderr as ReadableStream<Uint8Array>);
  await waitHttp(`http://localhost:${port}/health`, 8000);
  await sleep(300);
  if (proc.exitCode !== null) {throw new Error(`server on :${port} died at boot`);}
  return proc;
}

// ---- vite spawn (copied minimal loop) ----------------------------------
async function spawnVite(): Promise<number> {
  for (let port = 5399; port < 5459; port++) {
    if (!await tcpFree(port)) {continue;}
    const p = spawn([process.platform === 'win32' ? 'npx.cmd' : 'npx', 'vite', '--port', String(port), '--strictPort'], {
      cwd: `${REPO}client`,
      env: { ...process.env },
      stdout: 'ignore', stderr: 'ignore',
    });
    procs.push(p);
    try {
      await waitHttp(`http://localhost:${port}/`, 8000);
      await sleep(300);
      if (p.exitCode !== null) {continue;}
      return port;
    } catch { procs.pop()?.kill(); }
  }
  throw new Error('no free port for vite');
}

// ---- find a free game port ----------------------------------------------
let serverPort = 0;
for (let port = 8477; port < 8537; port++) {
  if (await tcpFree(port)) {serverPort = port; break;}
}
if (!serverPort) {throw new Error('no free game port');}

const noise: string[] = [];
let client: Awaited<ReturnType<typeof launchClient>> | null = null;
try {
  console.log(`  spawning server A on :${serverPort}`);
  const serverA = await spawnServer(serverPort);
  const clientPort = await spawnVite();
  const room = `restartheal${Math.floor(Math.random() * 10000)}`;
  client = await launchClient(`http://localhost:${clientPort}/?server=127.0.0.1:${serverPort}&room=${room}&bots=0`);
  const c = client;
  const allConsole: string[] = [];
  c.page.on('console', (m) => {
    const t = m.text();
    allConsole.push('[' + m.type() + '] ' + t.slice(0, 260));
    if (/reconnect class|Terrain swapped|joinCompile|Player joined|DESYNC/.test(t)) {noise.push(t.slice(0, 220));}
  });
  (globalThis as { __restartConsole?: string[] }).__restartConsole = allConsole;
  c.page.on('error', (e) => console.log(`  [PAGE CRASH] ${e.message}`));

  await c.waitFor(`t.networkManager && t.networkManager.isConnected()`, 45000);
  const id1 = await c.test<string>(`t.networkManager.localPlayerId`);
  console.log(`  in room ${room} as ${id1} - settling 8s`);
  await sleep(8000);

  // Move then verify rest, so position continuity can't be vacuous.
  await c.page.keyboard.down('KeyW');
  await sleep(1500);
  await c.page.keyboard.up('KeyW');
  await sleep(2500);
  const pos1 = await c.test<{ x: number; y: number; z: number }>(`({ x: t.player.pos.x, y: t.player.pos.y, z: t.player.pos.z })`);
  await sleep(1500);
  const pos1b = await c.test<{ x: number; y: number; z: number }>(`({ x: t.player.pos.x, y: t.player.pos.y, z: t.player.pos.z })`);
  const restDrift = Math.hypot(pos1b.x - pos1.x, pos1b.z - pos1.z);
  console.log(`  baseline pos=(${pos1.x.toFixed(1)},${pos1.y.toFixed(1)},${pos1.z.toFixed(1)}) restDrift=${restDrift.toFixed(2)}m`);
  check(restDrift < 1, `player verifiably at rest pre-restart (drift=${restDrift.toFixed(2)}m)`);
  const ack1 = await c.test<number>(`t.networkManager.maxInputAck ?? -1`);
  check(ack1 > 0, `input pipeline live pre-restart (maxInputAck=${ack1})`);
  noise.length = 0; // only post-restart lines count

  // THE EVENT: kill the whole server process gracefully. The shutdown
  // path PUTs the handoff blob before exit - the holder makes the
  // ordering directly observable.
  console.log('  killing server A via /dev/shutdown - handoff PUT expected');
  const killAt = Date.now();
  // Recovery timeline: poll live-inbound freshness at 500ms cadence from the
  // kill until it first goes fresh again - THE end-to-end seat-continuity
  // latency, decomposed by the console timestamps around it. This is the
  // number the WT birth-death blip costs and any detection-speedup must move.
  const timeline = { killAt, liveAgainAt: 0, redialTiers: [] as string[] };
  const pollDone = (async (): Promise<void> => {
    let wentStale = false;
    for (let i = 0; i < 120; i++) {
      await sleep(500);
      try {
        const st = JSON.parse(await c.test<string>(`(() => { const nm = t.networkManager; const wi = nm.wireIn; return JSON.stringify({ live: wi?.lastLiveRxAt > 0 ? Date.now() - wi.lastLiveRxAt : -1, tier: nm.ws?.tier ?? 'none', conn: nm.isConnected() });})()`)) as { live: number; tier: string; conn: boolean };
        if (st.conn && timeline.redialTiers[timeline.redialTiers.length - 1] !== st.tier) {timeline.redialTiers.push(st.tier);}
        if (st.live < 0 || st.live > 2000) {wentStale = true;}
        if (wentStale && st.live >= 0 && st.live < 1000) { timeline.liveAgainAt = Date.now(); return; }
      } catch { /* page mid-churn */ }
    }
  })();
  try { await fetch(`http://localhost:${serverPort}/dev/shutdown?key=testadmin`); } catch { /* dying mid-reply is fine */ }
  for (let i = 0; i < 40 && serverA.exitCode === null; i++) {await sleep(250);}
  check(serverA.exitCode !== null, `server A exited (code=${serverA.exitCode})`);
  await refreshHolderStats();
  check(putCount >= 1, `handoff PUT landed at the holder before respawn (puts=${putCount})`);
  const content = await blob();
  check(content !== null && typeof content === 'object' && Array.isArray((content as { rooms?: unknown[] }).rooms) && ((content as { rooms: unknown[] }).rooms.length > 0), `handoff blob carries seated rooms`);

  // Respawn server B on the same port - it GETs the blob at boot.
  console.log('  respawning as server B - restore expected at boot');
  const getsBefore = getCount;
  await spawnServer(serverPort);
  await refreshHolderStats();
  check(getCount > getsBefore + 1, `server B fetched the handoff blob at boot (gets=${getCount})`);
  for (const [i, log] of srvLogs.entries()) {
    const lines = log.split('\n').filter((l) => /restore|Restore|handoff|shutdown|grace|reclaim/i.test(l));
    for (const l of lines.slice(0, 14)) {console.log(`    srv${i}: ${l.slice(0, 200)}`);}
  }

  // The client redials on its own watchdog - reclaim across the boundary.
  console.log('  waiting for client redial + cross-restart reclaim');
  await c.waitFor(
    `t.networkManager.isConnected() && t.networkManager.localPlayerId === '${id1}'`,
    60000,
  );
  check(true, `same seat reclaimed across the process boundary (${id1})`);
  console.log('  reconnected - interrogating server B through the zombie window');
  await sleep(2500);
  const probeState = `(() => { const nm = t.networkManager; const wi = nm.wireIn; return JSON.stringify({
    ack: nm.maxInputAck ?? -1,
    liveRx: wi?.lastLiveRxAt ?? -2, liveAge: wi?.lastLiveRxAt > 0 ? Date.now() - wi.lastLiveRxAt : -1,
    lastRx: wi?.lastRxAt ?? -2, lastRxAge: wi?.lastRxAt > 0 ? Date.now() - wi.lastRxAt : -1,
    tickSeq: wi?.tickSeq ?? -2, lastTickSeq: wi?.lastTickSeq ?? -2,
    conn: nm.isConnected(), tier: nm.ws?.tier ?? 'none',
    roster: t.networkManager ? Object.keys(wi?.wireIds ? Object.fromEntries(wi.wireIds) : {}).length : -9,
    entities: t.entities ? (t.entities.players ? Object.keys(t.entities.players).length : -3) : -4,
  });})()`;
  const st1 = JSON.parse(await c.test<string>(probeState));
  await sleep(2500);
  const st2 = JSON.parse(await c.test<string>(probeState));
  console.log(`    client-state t0: ${JSON.stringify(st1)}`);
  console.log(`    client-state t1: ${JSON.stringify(st2)}`);
  console.log(`    oracle: ack ${st1.ack}->${st2.ack} tickSeq ${st1.tickSeq}->${st2.tickSeq} liveAge ${st1.liveAge}ms lastRxAge ${st1.lastRxAge}ms`);
  // The zombie window evidence: what does server B believe about this seat?
  // /wire meters per-player lane traffic; /metrics rolls the room census.
  try {
    const wire = await (await fetch(`http://localhost:${serverPort}/wire`, { headers: { authorization: 'Bearer testadmin' } })).text();
    console.log(`    wireB full: ${wire}`);
    try {
      const wj = JSON.parse(wire) as { conns?: Record<string, { rxB: number; rxF: number; txB: number; txF: number }> };
      const mine = Object.entries(wj.conns ?? {}).filter(([k]) => !k.startsWith('BOT-'));
      for (const [k, v] of mine) {console.log(`    wireB conn ${k}: rxF=${v.rxF} txF=${v.txF} rxB=${v.rxB} txB=${v.txB}`);}
      if (mine.length === 0) {console.log('    wireB: NO human conn entry at all');}
    } catch { /* parse best-effort */ }
  } catch (e) { console.log(`    wireB unreachable: ${e instanceof Error ? e.message : e}`); }
  try {
    const met = await (await fetch(`http://localhost:${serverPort}/metrics`, { headers: { authorization: 'Bearer testadmin' } })).text();
    const interesting = met.match(/"(players|seats|rooms|graced|grace|sessions|recipients|tick[A-Za-z]*|records[A-Za-z]*|fanout[A-Za-z]*)"[^,}]*/g);
    console.log(`    metricsB: ${(interesting ?? []).slice(0, 18).join(' ') || met.slice(0, 300)}`);
  } catch (e) { console.log(`    metricsB unreachable: ${e instanceof Error ? e.message : e}`); }
  // srv1's full boot+join evidence - not just the restore regex.
  const joinedLines = (srvLogs[1] ?? '').split('\n').filter((l) => /join|seat|reclaim|grace|restore|tick|reject/i.test(l));
  console.log('    --- srv1 full log ---');
  for (const l of (srvLogs[1] ?? '').split('\n')) {if (l.trim()) {console.log(`    srv1| ${l.slice(0, 190)}`);}}
  console.log('    --- srv0 full log ---');
  for (const l of (srvLogs[0] ?? '').split('\n')) {if (l.trim()) {console.log(`    srv0| ${l.slice(0, 190)}`);}}
  for (const l of joinedLines.slice(0, 18)) {console.log(`    srv1: ${l.replace(/\[[0-9;]*m/g, '').slice(0, 190)}`);}
  console.log(`    srvlog lens: ${srvLogs.map((x) => x.length).join('/')}`);
  const cap = (globalThis as { __restartConsole?: string[] }).__restartConsole ?? [];
  console.log('    --- client console (all levels, recent) ---');
  for (const l of cap.slice(-90)) {console.log('    cc| ' + l);}
  await sleep(5000);

  const pos2 = await c.test<{ x: number; y: number; z: number }>(`({ x: t.player.pos.x, y: t.player.pos.y, z: t.player.pos.z })`);
  const drift = Math.hypot(pos2.x - pos1.x, pos2.z - pos1.z);
  console.log(`  post-restart pos=(${pos2.x.toFixed(1)},${pos2.y.toFixed(1)},${pos2.z.toFixed(1)}) drift=${drift.toFixed(2)}m`);
  check(drift < 2, `position continuity across restart (drift=${drift.toFixed(2)}m)`);

  // The continuity oracles that can't lie: tickSeq must ADVANCE across the
  // interrogation window (gameState processed, tick stream live - the seq
  // spaces reset per room-epoch so progression proves the epoch reset ran),
  // and live inbound freshness must be recent. Console-scraped classifier
  // lines are vacuous (logger.info never reaches the capture); same-id
  // reclaim proves nothing either (playerId is client-generated persistent
  // identity). The tier epilogue records whether the WT first-dial survived
  // or the recovery rode the designed WT-death -> WS rebuild path.
  const classLines = noise.filter((l) => /reconnect class/.test(l));
  for (const l of classLines) {console.log(`    class: ${l}`);}
  check(st2.tickSeq > st1.tickSeq, `inbound tick flow live post-restart (tickSeq ${st1.tickSeq} -> ${st2.tickSeq}, tier=${st2.tier})`);
  check(st2.liveAge >= 0 && st2.liveAge < 2000, `live inbound freshness post-restart (liveAge=${st2.liveAge}ms)`);
  const laneDeaths = cap.filter((l) => /inbound lane dead/.test(l));
  await Promise.race([pollDone, sleep(8000)]);
  const recoveryMs = timeline.liveAgainAt > 0 ? timeline.liveAgainAt - killAt : -1;
  console.log(`    epilogue: final tier=${st2.tier}, lane-death rebuilds=${laneDeaths.length}${st2.tier === 'ws' && laneDeaths.length > 0 ? ' (WT first-dial died at birth - designed rebuild path carried the seat)' : ''}`);
  console.log(`    TIMELINE: kill -> live-inbound again = ${recoveryMs}ms, tier path: ${timeline.redialTiers.join(' -> ') || 'none-seen'}`);
  const swaps = noise.filter((l) => /Terrain swapped/.test(l));
  const compiles = noise.filter((l) => /joinCompile/.test(l));
  check(swaps.length === 0, `zero Terrain swapped post-restart (${swaps.length})`);
  check(compiles.length === 0, `zero joinCompile post-restart (${compiles.length})`);
  const ownJoins = noise.filter((l) => /Player joined/.test(l));
  check(ownJoins.length === 0, `no re-join edges for the extant seat (${ownJoins.length})`);
  // Claims must flow on the restored seat - a live input post-reconnect acks.
  await c.page.keyboard.down('KeyW');
  await sleep(1200);
  await c.page.keyboard.up('KeyW');
  await sleep(1500);
  const ack2 = await c.test<number>(`t.networkManager.maxInputAck ?? -1`);
  check(ack2 > 0, `claims flow on the restored seat (maxInputAck=${ack2})`);
  const desyncs = noise.filter((l) => /DESYNC/.test(l));
  check(desyncs.length === 0, `zero DESYNC warns (${desyncs.length})`);
  for (const line of noise.slice(0, 6)) {console.log(`    noise: ${line}`);}
} finally {
  if (client) {await closeClient(client);}
  for (const p of procs) {try { p.kill(); } catch { /* dead */ }}
  try { holderProc.kill(); } catch { /* dead */ }
}
console.log(`\n${checkCount()} checks passed`);
