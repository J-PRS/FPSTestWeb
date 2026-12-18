// Wake-cycle leak probe - the field condition no probe has exercised:
// hidden-tab freeze/resync cycles. The 4.2h field session (Mesh 598->
// 8293, Sprite 45->3601) alt-tabbed, hit compile hitches, and rode a
// server restart; every wake rebase mass-purges volatile FX and reseats
// truth. Anything the purge misses ratchets per cycle.
//
// Method: combat soaks while the page is repeatedly backgrounded. In
// headless chrome a non-front page goes hidden (visibilitychange fires,
// RAF throttles) - a second blank page is brought to front for the
// freeze window, then the game page returns. Census after each wake.
// Ratchet per cycle convicts the rebase path; flat acquits it.
//
// Run: E2E_GPU=1 bun _tools/e2e/wakecycle.ts  (spawns :8010)
import { launchClient, closeClient } from './browser.ts';
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, openSync, writeFileSync } from 'node:fs';

const PORT = '8010';
const CYCLES = 10;
const HIDDEN_MS = 20_000; // past the HIDDEN_RESYNC_MS gate - every cycle rebases
const URL = `http://localhost:5500/quickjoin?server=127.0.0.1:${PORT}&bots=10&autopilot=1&debug=1`;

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
  const out = openSync('_tools/devin_scratch/wakecycle-server.log', 'a');
  spawn('bun', ['src/server.ts'], {
    cwd: 'C:/TEMP/_WEB/FPSWebTest/server_bun',
    env: { ...process.env, FPS_PORT: PORT },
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
  return { total, meshN, spriteN, keys: Object.fromEntries(keys), hidden: document.hidden };
})()`;

interface Census { total: number; meshN: number; spriteN: number; keys: Record<string, number>; hidden?: boolean; error?: string }

killServer();
spawnServer();
if (!(await waitServerUp(15))) {
  console.log('server never came up - aborting');
  process.exitCode = 1;
  throw new Error('server bind failed');
}
console.log(`server up - ${CYCLES} hide/wake cycles`);

// noReap everywhere: objsoak40 is running in parallel on :8005 and the
// reaper would kill its browser.
const client = await launchClient(URL, { noReap: true });
client.page.on('error', (e): void => console.log(`[page-crash] ${e.message}`));
try {
  await client.waitFor('t.diag', 90000);
  await client.waitFor('t.networkManager.isConnected()', 30000).catch((): void => console.log('warn: connect slow'));
  await new Promise((r) => setTimeout(r, 30_000)); // warmup

  // The blank page used to background the game page.
  const browser = client.page.browser();
  const blank = await browser.newPage();
  await blank.goto('about:blank').catch((): void => undefined);

  const census = async (): Promise<Census | null> => client.page.evaluate((src: string): unknown => eval(src), CENSUS).catch((): null => null) as Promise<Census | null>;

  // Verify the hiding mechanism actually works before trusting verdicts.
  await blank.bringToFront();
  await new Promise((r) => setTimeout(r, 1500));
  const probe = await census();
  console.log(`hidden check: document.hidden=${probe?.hidden} (must be true or the probe is blind)`);
  await client.page.bringToFront();
  await new Promise((r) => setTimeout(r, 1500));
  if (!probe?.hidden) {
    console.log('WAKECYCLE BLIND - headless page does not go hidden when backgrounded');
    // Fall through anyway - cycles still exercise visibility-handler-freeze
    // adjacent behavior, but the verdict means less.
  }

  const c0 = await census();
  if (!c0) { throw new Error('baseline census failed'); }
  console.log(`baseline: total=${c0.total} meshes=${c0.meshN} sprites=${c0.spriteN}`);
  const series: { cyc: number; total: number; meshN: number; spriteN: number; keys: Record<string, number> }[] = [{ cyc: 0, ...c0 }];

  for (let cyc = 1; cyc <= CYCLES; cyc++) {
    // Freeze: blank page forward, game hidden. Server keeps simulating;
    // the client starves.
    await blank.bringToFront();
    await new Promise((r) => setTimeout(r, HIDDEN_MS));
    // Wake: game page forward again - visibilitychange fires the rebase,
    // volatile purge runs, resync reseats truth. Give the drain 8s.
    await client.page.bringToFront();
    await new Promise((r) => setTimeout(r, 8000));
    const c = await census();
    if (!c) { console.log(`cyc ${cyc}: census failed`); continue; }
    series.push({ cyc, ...c });
    console.log(`cyc ${cyc}: total=${c.total} (+${c.total - c0.total}) meshes +${c.meshN - c0.meshN} sprites +${c.spriteN - c0.spriteN}`);
  }
  try { mkdirSync('_tools/e2e/out', { recursive: true }); writeFileSync('_tools/e2e/out/wakecycle-series.json', JSON.stringify(series, null, 1)); } catch { /* best effort */ }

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
  const growth = (last.total - first.total) / Math.max(series.length - 1, 1);
  console.log(growth > 2 ? `WAKECYCLE CONVICTS: +${growth.toFixed(1)} objects/cycle` : `WAKECYCLE CLEAN: ${growth.toFixed(1)} objects/cycle`);
} finally {
  await closeClient(client);
  killServer();
}
