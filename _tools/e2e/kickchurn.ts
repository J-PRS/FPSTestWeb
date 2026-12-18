// Kick-churn rig-leak probe - churnsoak v2 without the multi-browser
// reaper problem. One observer client; server-side bots are KICKED via
// the admin API on a cycle. Bot autofill seats a replacement, so each
// cycle is a full remote-rig teardown + rebuild in the observer's scene.
// A rig dispose miss ratchets the census per cycle; healthy cleanup
// stays flat. Requires the server spawned with FPS_ADMIN_TOKEN.
//
// Run: E2E_GPU=1 bun _tools/e2e/kickchurn.ts  (spawns :8009)
import { launchClient, closeClient } from './browser.ts';
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, openSync, writeFileSync } from 'node:fs';

const PORT = '8009';
const TOKEN = 'kickprobe';
const CYCLES = 14;
const URL = `http://localhost:5500/quickjoin?server=127.0.0.1:${PORT}&bots=8&autopilot=1&debug=1`;

const serverPid = (): number | null => {
  try {
    const out = execSync('netstat -ano').toString();
    for (const line of out.split('\n')) {
      if (line.includes(`:${PORT}`) && line.includes('LISTENING')) {
        const pid = Number(line.trim().split(/\s+/).pop());
        if (pid > 0) {return pid;}
      }
    }
  } catch { /* fallthrough */ }
  return null;
};
const spawnServer = (): void => {
  const out = openSync('_tools/devin_scratch/kickchurn-server.log', 'a');
  spawn('bun', ['src/server.ts'], {
    cwd: 'C:/TEMP/_WEB/FPSWebTest/server_bun',
    env: { ...process.env, FPS_PORT: PORT, FPS_ADMIN_TOKEN: TOKEN },
    stdio: ['ignore', out, out], detached: true,
  }).unref();
};
const waitServerUp = async (secs: number): Promise<boolean> => {
  for (let i = 0; i < secs * 2; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) {return true;}
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
};
const killServer = (): void => {
  const pid = serverPid();
  if (pid) { try { execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' }); } catch { /* best effort */ } }
};

const admin = async (path: string): Promise<unknown> => {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}${path}${path.includes('?') ? '&' : '?'}key=${TOKEN}`, { method: 'POST', signal: AbortSignal.timeout(4000) });
    return r.status;
  } catch (e) { return String(e).slice(0, 60); }
};
const rooms = async (): Promise<string> => {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/admin/rooms?key=${TOKEN}`, { signal: AbortSignal.timeout(4000) });
    return await r.text();
  } catch (e) { return String(e).slice(0, 60); }
};

const CENSUS = `
(() => {
  const t = window.__test;
  const scene = (t && t.scene);
  if (!scene) { return { error: 'no scene' }; }
  const tagAt = (o) => {
    const u = o.userData || {};
    const dbg = u.dbg || {};
    const probe = u.probe || {};
    return dbg.label || probe.label || dbg.kind || probe.kind || u.kind || o.name || undefined;
  };
  const keys = new Map();
  let total = 0, meshN = 0, spriteN = 0;
  scene.traverse((o) => {
    if (!o.isMesh && !o.isLine && !o.isSprite && !o.isPoints) { return; }
    total += 1;
    if (o.isMesh) { meshN += 1; }
    if (o.isSprite) { spriteN += 1; }
    let tag;
    for (let n = o; n; n = n.parent) { const x = tagAt(n); if (x) { tag = x; break; } }
    if (!tag) { tag = o.isInstancedMesh ? 'instPoolUntagged' : o.type; }
    const geo = (o.geometry && o.geometry.type) || '?';
    const mat = (o.material && o.material.type) || '?';
    let root = o;
    while (root.parent && root.parent.type !== 'Scene') { root = root.parent; }
    const rt = root === o ? 'self' : (tagAt(root) || root.name || root.type);
    const key = tag + '|' + geo + '/' + mat + '@' + rt;
    keys.set(key, (keys.get(key) || 0) + 1);
  });
  return { total, meshN, spriteN, keys: Object.fromEntries(keys) };
})()`;

interface Census { total: number; meshN: number; spriteN: number; keys: Record<string, number>; error?: string }

killServer();
spawnServer();
if (!(await waitServerUp(15))) {
  console.log('server never came up - aborting');
  process.exitCode = 1;
  throw new Error('server bind failed');
}
console.log(`server up - ${CYCLES} kick cycles`);

const client = await launchClient(URL, { noReap: true });
client.page.on('error', (e): void => console.log(`[page-crash] ${e.message}`));
try {
  await client.waitFor('t.diag', 90000);
  await client.waitFor('t.networkManager.isConnected()', 30000).catch((): void => console.log('warn: connect slow'));
  await new Promise((r) => setTimeout(r, 30_000)); // warmup - world builds, bots seat

  const census = async (): Promise<Census | null> => client.page.evaluate((src: string): unknown => eval(src), CENSUS).catch((): null => null) as Promise<Census | null>;

  const c0 = await census();
  if (!c0) { throw new Error('baseline census failed'); }
  console.log(`baseline: total=${c0.total} meshes=${c0.meshN} sprites=${c0.spriteN}`);
  const series: { cyc: number; total: number; meshN: number; spriteN: number; keys: Record<string, number> }[] = [{ cyc: 0, ...c0 }];

  for (let cyc = 1; cyc <= CYCLES; cyc++) {
    // Pick a bot to kick: read the roster from the observer (world.remotePlayers
    // names carry the BOT- prefix), then kick it server-side. Autofill reseats.
    // Server-side truth: /admin/rooms lists the authoritative player ids.
    // Client roster keys are internal re-keys - they 404'd every kick.
    let victim: string | null = null;
    try {
      const roster = JSON.parse(await rooms()) as { players?: { id?: string; name?: string }[]; names?: { id?: string; name?: string }[] }[];
      for (const room of roster ?? []) {
        for (const p of room.names ?? room.players ?? []) {
          const id = String(p.id ?? '');
          const nm = String(p.name ?? '');
          if (id.startsWith('BOT-') || nm.startsWith('BOT-')) { victim = id; break; }
        }
        if (victim) { break; }
      }
    } catch { /* fallthrough */ }
    if (!victim) { console.log(`cyc ${cyc}: no bot found - skipping`); continue; }
    const kickRes = await admin(`/admin/kick?player=${encodeURIComponent(victim)}`);
    // The kick drops the rig in the observer; autofill seats a fresh bot
    // within seconds (new rig load). 30s per cycle: 20s for reseat+load,
    // 10s of combat before census.
    await new Promise((r) => setTimeout(r, 30_000));
    const c = await census();
    if (!c) { console.log(`cyc ${cyc}: census failed`); continue; }
    series.push({ cyc, ...c });
    const dT = c.total - c0.total;
    const dM = c.meshN - c0.meshN;
    const dS = c.spriteN - c0.spriteN;
    console.log(`cyc ${cyc}: kick=${victim} (${String(kickRes).slice(0, 30)}) total=${c.total} (+${dT}) meshes +${dM} sprites +${dS}`);
  }
  try { mkdirSync('_tools/e2e/out', { recursive: true }); writeFileSync('_tools/e2e/out/kickchurn-series.json', JSON.stringify(series, null, 1)); } catch { /* best effort */ }

  // Verdict: totals trend + key-level movers across the whole series.
  const first = series[0]!, last = series[series.length - 1]!;
  console.log(`\nVERDICT DATA: total ${first.total}->${last.total} meshes ${first.meshN}->${last.meshN} sprites ${first.spriteN}->${last.spriteN} across ${series.length - 1} cycles`);
  const allKeys = new Set<string>();
  for (const s of series) { for (const k of Object.keys(s.keys)) { allKeys.add(k); } }
  const movers: { key: string; from: number; to: number }[] = [];
  for (const k of allKeys) {
    const a = first.keys[k] ?? 0;
    const b = last.keys[k] ?? 0;
    if (Math.abs(b - a) >= 5) { movers.push({ key: k, from: a, to: b }); }
  }
  movers.sort((x, y): number => (y.to - y.from) - (x.to - x.from));
  for (const m of movers.slice(0, 15)) { console.log(`  ${m.key}: ${m.from}->${m.to}`); }
  const meshGrowthPerCycle = (last.meshN - first.meshN) / Math.max(series.length - 1, 1);
  console.log(meshGrowthPerCycle > 3 ? `KICKCHURN CONVICTS: +${meshGrowthPerCycle.toFixed(1)} meshes/cycle` : `KICKCHURN CLEAN: ${meshGrowthPerCycle.toFixed(1)} meshes/cycle`);
} finally {
  await closeClient(client);
  killServer();
}
