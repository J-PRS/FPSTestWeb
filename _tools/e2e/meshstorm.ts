// Mesh storm probe - the long-session object-leak reproduction. The
// 4-hour field dump (2026-12-15) convicted 12k mounted objects / 9.3k
// draw calls where a healthy frame holds ~1k/300: a slow leak. Prime
// suspect: the continuation rejoin - every server restart re-seats the
// world IN PAGE (no navigation reset), and dev auto-restarts make that
// a per-minute event in the field. This probe cycles kill/reconnect
// and censuses the scene after each. Growth-per-cycle is the
// conviction; the sub-census (geometry/material/root-parent grouping)
// names the leaking population outright.
//
// The census is evaluated IN PAGE rather than read from the diag text -
// the probe stays independent of tree state (a broken build can't
// blind it), and the same eval doubles as the instrument spec for the
// permanent deadAudit sub-census.
//
// Run: E2E_GPU=1 bun _tools/e2e/meshstorm.ts   (spawns its own :8004)
import { launchClient, closeClient } from './browser.ts';
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, openSync, writeFileSync } from 'node:fs';

const PORT = '8004';
const CYCLES = 3;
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
  const out = openSync('_tools/devin_scratch/meshstorm-server.log', 'a');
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

let failures = 0;
const verdict = (ok: boolean, label: string, detail: unknown): void => {
  if (!ok) { failures += 1; }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} ${JSON.stringify(detail)}`);
};

killServer();
spawnServer();
if (!(await waitServerUp(15))) {
  console.log('initial server never came up - aborting');
  process.exitCode = 1;
  throw new Error('server bind failed');
}
console.log('server up');

const client = await launchClient(URL);
client.page.on('error', (e): void => console.log(`[page-crash] ${e.message}`));

// In-page scene census: count mounted objects by tag-or-type, then
// break down any bucket past 100 by geometry/material/root-parent.
// Mirrors core/deadAudit.ts's tag rules loosely - enough to separate
// tagged systems from loose content.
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
  const counts = new Map();
  const subs = new Map();
  scene.traverse((o) => {
    if (!o.isMesh && !o.isLine && !o.isSprite && !o.isPoints) { return; }
    let tag;
    for (let n = o; n; n = n.parent) { const x = tagAt(n); if (x) { tag = x; break; } }
    if (!tag) { tag = o.isInstancedMesh ? 'instPoolUntagged' : o.type; }
    counts.set(tag, (counts.get(tag) || 0) + 1);
    const geo = (o.geometry && o.geometry.type) || '?';
    const mat = (o.material && o.material.type) || '?';
    let root = o;
    while (root.parent && root.parent.type !== 'Scene') { root = root.parent; }
    const rt = root === o ? 'self' : (tagAt(root) || root.name || root.type);
    const key = tag + '|' + geo + '/' + mat + '@' + rt;
    const cur = subs.get(key) || { n: 0, ex: '' };
    cur.n += 1;
    if (!cur.ex) {
      let chain = '';
      for (let p = o.parent, d = 0; p && d < 2; p = p.parent, d += 1) { chain += p.type + (p.name ? '(' + p.name + ')' : '') + '<'; }
      cur.ex = 'at ' + Math.round(o.position.x) + ',' + Math.round(o.position.y) + ',' + Math.round(o.position.z) + ' up:' + (chain || 'root');
    }
    subs.set(key, cur);
  });
  const total = [...counts.values()].reduce((s, n) => s + n, 0);
  const big = [...counts.entries()].filter(([, n]) => n >= 100).map(([tg]) => tg);
  const breakdown = [...subs.entries()]
    .filter(([k]) => big.includes(k.split('|')[0]))
    .sort((a, b) => b[1].n - a[1].n).slice(0, 8)
    .map(([k, v]) => v.n + 'x ' + k.split('|')[1] + ' ' + v.ex);
  const countsTop = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([tg, n]) => tg + ':' + n);
  return { total, countsTop, breakdown };
})()`;

interface Census { total: number; countsTop: string[]; breakdown: string[]; error?: string }
const census = async (): Promise<Census | null> => {
  const r = await client.page.evaluate((src: string): unknown => {
    // eslint-disable-next-line no-eval
    return eval(src);
  }, censusEval).catch((): null => null);
  return r as Census | null;
};
const printCensus = (c: Census | null, label: string): void => {
  if (!c) { console.log(`  [${label}] census eval failed`); return; }
  console.log(`  [${label}] total=${c.total} | ${c.countsTop.join(' ')}`);
  for (const b of c.breakdown) { console.log(`    sub ${b}`); }
};

try {
  await client.waitFor('t.diag', 60000);
  await client.waitFor('t.networkManager.isConnected()', 30000).catch((): void => console.log('warn: connect slow'));
  console.log('baseline: 20s combat before any storm');
  await new Promise((r) => setTimeout(r, 20_000));
  const c0 = await census();
  printCensus(c0, 'baseline');
  const base = c0?.total ?? -1;
  verdict(base > 0, 'baseline census captured', { base });

  const counts: number[] = [base];
  const snap: Record<string, unknown> = { baseline: c0 };
  for (let cycle = 1; cycle <= CYCLES; cycle += 1) {
    console.log(`storm cycle ${cycle}/${CYCLES}: killing server`);
    killServer();
    await new Promise((r) => setTimeout(r, 2500));
    spawnServer();
    let up = await waitServerUp(10);
    if (!up) { spawnServer(); up = await waitServerUp(10); }
    if (!up) { verdict(false, `cycle ${cycle} server respawn`, {}); continue; }

    // Rejoin may navigate OR continue in-page - either way __test must
    // re-arm before evals mean anything.
    await client.waitFor('t.diag', 60000).catch((): void => console.log('warn: diag re-arm slow'));
    let reconnected = false;
    for (let i = 0; i < 20 && !reconnected; i++) {
      reconnected = await client.page.evaluate((): boolean =>
        Boolean((window as unknown as { __test?: { networkManager?: { isConnected(): boolean } } }).__test?.networkManager?.isConnected())).catch((): boolean => false);
      if (!reconnected) {await new Promise((r) => setTimeout(r, 1500));}
    }
    verdict(reconnected, `cycle ${cycle} client reconnected`, {});
    console.log('  reconnected - 15s settle combat');
    await new Promise((r) => setTimeout(r, 15_000));
    const cc = await census();
    printCensus(cc, `cycle ${cycle}`);
    snap[`cycle${cycle}`] = cc;
    counts.push(cc?.total ?? base);
  }
  try { mkdirSync('_tools/e2e/out', { recursive: true }); writeFileSync('_tools/e2e/out/meshstorm-dump.json', JSON.stringify(snap, null, 1)); } catch { /* best effort */ }

  // Churn is real (fx spawns/respawns legitimately mount and unmount)
  // so exact-zero is the wrong ask - but a REJOIN must not ratchet.
  // 60 objects per cycle is the noise band; the field leak ran
  // hundreds per restart.
  const growth = counts.length > 1 ? (counts[counts.length - 1]! - counts[0]!) / (counts.length - 1) : 0;
  verdict(growth < 60, `object growth per rejoin cycle under 60 (${growth.toFixed(0)})`, { growth: Math.round(growth), counts });

  console.log(failures === 0 ? 'MESHSTORM PASS' : `MESHSTORM FAIL (${failures} verdicts)`);
  if (failures > 0) { process.exitCode = 1; }
} finally {
  await closeClient(client);
  killServer();
}
