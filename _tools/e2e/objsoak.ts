// Object soak - the time-driven leak hunt. meshstorm acquitted rejoins
// (no ratchet across kill/reconnect cycles), so the 4h field leak
// (Mesh 598->8293, Sprite 45->3601) is combat/time-driven. This probe
// censuses the scene every minute across sustained heavy combat and
// diffs SUB-BUCKET keys (geometry/material/root-parent) - a population
// that climbs monotonically names its own shape, no static guessing.
//
// Run: E2E_GPU=1 bun _tools/e2e/objsoak.ts [--mins 8]  (spawns :8005)
import { launchClient, closeClient } from './browser.ts';
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, openSync, writeFileSync } from 'node:fs';

const PORT = '8005';
const MINS = Number(process.argv[process.argv.indexOf('--mins') + 1] || 8);
const URL = `http://localhost:5500/quickjoin?server=127.0.0.1:${PORT}&bots=12&autopilot=1&debug=1`;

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
  const out = openSync('_tools/devin_scratch/objsoak-server.log', 'a');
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

killServer();
spawnServer();
if (!(await waitServerUp(15))) {
  console.log('server never came up - aborting');
  process.exitCode = 1;
  throw new Error('server bind failed');
}
console.log('server up');

const client = await launchClient(URL);
client.page.on('error', (e): void => console.log(`[page-crash] ${e.message}`));

// Full sub-key census: every object counts under tag-or-type, then
// geometry/material/root-parent - the diff key. Counts per key are the
// time series the verdict reads.
const censusEval = `
(() => {
  const t = window.__test;
  const scene = (window.__inspect && window.__inspect.scene) || (t && t.scene);
  if (!scene) { return { error: 'no scene' }; }
  const tagAt = (o) => {
    const u = o.userData || {};
    const dbg = u.dbg || {};
    const probe = u.probe || {};
    return dbg.label || probe.label || dbg.kind || probe.kind || u.kind || o.name || undefined;
  };
  const keys = new Map();
  let total = 0;
  scene.traverse((o) => {
    if (!o.isMesh && !o.isLine && !o.isSprite && !o.isPoints) { return; }
    total += 1;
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
  return { total, keys: Object.fromEntries(keys) };
})()`;

interface Census { total: number; keys: Record<string, number>; error?: string }
const census = async (): Promise<Census | null> => {
  const r = await client.page.evaluate((src: string): unknown => {
    // eslint-disable-next-line no-eval
    return eval(src);
  }, censusEval).catch((): null => null);
  return r as Census | null;
};

try {
  await client.waitFor('t.diag', 60000);
  await client.waitFor('t.networkManager.isConnected()', 30000).catch((): void => console.log('warn: connect slow'));
  console.log(`soaking ${MINS} minutes of bots=12 combat - census every 60s`);
  const series: { min: number; total: number; keys: Record<string, number> }[] = [];
  for (let m = 0; m <= MINS; m += 1) {
    if (m > 0) {await new Promise((r) => setTimeout(r, 60_000));}
    const c = await census();
    if (!c || c.error) { console.log(`  min ${m}: census failed`); continue; }
    series.push({ min: m, total: c.total, keys: c.keys });
    console.log(`  min ${m}: total=${c.total}`);
  }
  try { mkdirSync('_tools/e2e/out', { recursive: true }); writeFileSync('_tools/e2e/out/objsoak-series.json', JSON.stringify(series, null, 1)); } catch { /* best effort */ }
  if (series.length < 3) {
    console.log('OBJSOAK INCONCLUSIVE - too few censuses');
    process.exitCode = 1;
  } else {
    // Verdict pass 1: sub-keys that grew monotonically and materially.
    const first = series[0]!, last = series[series.length - 1]!;
    const allKeys = new Set([...Object.keys(first.keys), ...Object.keys(last.keys)]);
    const climbers: { key: string; from: number; to: number; series: number[] }[] = [];
    for (const k of allKeys) {
      const vals = series.map((s) => s.keys[k] ?? 0);
      const delta = (vals[vals.length - 1] ?? 0) - (vals[0] ?? 0);
      // Monotonic-ish: end higher than start AND end is the max - churn
      // oscillates, leaks ratchet.
      const isRatchet = delta >= 8 && vals[vals.length - 1] === Math.max(...vals);
      if (isRatchet) {climbers.push({ key: k, from: vals[0] ?? 0, to: vals[vals.length - 1] ?? 0, series: vals });}
    }
    climbers.sort((a, b) => (b.to - b.from) - (a.to - a.from));
    const totals = series.map((s) => s.total);
    console.log(`totals series: ${totals.join(' -> ')}`);
    if (climbers.length === 0) {
      console.log('OBJSOAK PASS - no ratcheting population');
    } else {
      console.log(`OBJSOAK CONVICTS (${climbers.length} ratcheting populations):`);
      for (const cl of climbers.slice(0, 8)) {
        console.log(`  ${cl.key}: ${cl.from} -> ${cl.to}  [${cl.series.join(',')}]`);
      }
      process.exitCode = 1;
    }
  }
} finally {
  await closeClient(client);
  killServer();
}
