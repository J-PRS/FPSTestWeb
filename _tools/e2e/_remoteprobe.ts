// Remote-cost decomposition probe v2 - crash-safe sibling of _perfprobe.ts:
// every sample row appends to the log immediately, so a renderer crash or
// frame detach still leaves the data. autoq pinned off so the quality
// ladder can't contaminate the A/B. Samples the full __perf table (fxJob
// subspans rTick/rCosmetics/rSetClass/rStatusVis/rEnsure ride inside it).
// Run: E2E_GPU=1 bun _tools/e2e/_remoteprobe.ts [seconds-per-regime]
import { launchClient, closeClient } from './browser.ts';
import { appendFileSync } from 'node:fs';

const LOG = `${process.env.TEMP ?? '/tmp'}/remoteprobe.log`;
const REGIME_S = Number(process.argv[2] ?? 30);
const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1&debug=1';

function logline(s: string): void {
  try { appendFileSync(LOG, s + '\n'); } catch { /* best-effort */ }
}
logline(`\n=== run ${new Date().toISOString()} ===`);

const client = await launchClient(URL, { preload: "localStorage.setItem('fps-autoq','false')" });

interface Row { regime: string; t: number; phases: Record<string, number> }
const rows: Row[] = [];
let detached = false;
client.page.on('framedetached', (): void => { detached = true; });
client.page.on('error', (): void => { detached = true; });

const KEYS = ['remotes', 'rTick', 'rCosmetics', 'rSetClass', 'rStatusVis', 'rEnsure', 'rDeadEdge',
  'max:remotes', 'max:rTick', 'max:rCosmetics', 'max:rSetClass', 'max:rStatusVis', 'max:rEnsure',
  'pPre', 'pUpd', 'pLife', 'pUpdF', 'pLifeF', 'pN', 'pPhys', 'pRib', 'pRope', 'pCells', 'max:pPre', 'max:pUpd', 'max:pLife', 'max:pUpdF', 'max:pLifeF', 'max:pPhys', 'max:pRib', 'max:pRope', 'max:pCells',
  'player', 'render', 'frame', 'fx', 'proj', 'draws', 'trisK', 'gpu'];

async function sampleOnce(regime: string, i: number): Promise<boolean> {
  try {
    const row = await client.page.evaluate(`(() => {
      const p = window.__perf;
      if (typeof p !== 'function') { return null; }
      const phases = p();
      const out = {};
      for (const k of Object.keys(phases ?? {})) { const v = phases[k]; if (typeof v === 'number') { out[k] = Math.round(v * 100) / 100; } }
      return out;
    })()`);
    if (!row) { return true; }
    rows.push({ regime, t: rows.length, phases: row as Record<string, number> });
    const parts = KEYS.filter((k) => (row as Record<string, number>)[k] !== undefined)
      .map((k) => `${k}=${(row as Record<string, number>)[k]}`);
    logline(`${regime}#${i} ${parts.join(' ')}`);
    return true;
  } catch (e) {
    logline(`${regime}#${i} EVAL-FAIL ${String(e).slice(0, 120)}`);
    return false;
  }
}

async function sample(regime: string, seconds: number): Promise<void> {
  const endAt = Date.now() + seconds * 1000;
  let i = 0;
  while (Date.now() < endAt && !detached) {
    await new Promise((r) => setTimeout(r, 500));
    i += 1;
    if (!(await sampleOnce(regime, i))) { break; }
  }
}

async function forceLod(l: 0 | 1 | null): Promise<boolean> {
  try {
    return await client.page.evaluate(`(() => {
      if (typeof window.__forceRemoteLod !== 'function') { return false; }
      window.__forceRemoteLod(${l === null ? 'null' : l});
      return true;
    })()`);
  } catch { return false; }
}

try {
  await client.page.waitForFunction('window.__perf && window.__forceRemoteLod', { timeout: 120000 });
  console.log('hooks live - warmup 15s');
  await new Promise((r) => setTimeout(r, 15000));
  await sample('base1', REGIME_S);
  const forced = await forceLod(1);
  logline(`forceLod(1) applied=${forced}`);
  console.log(`lodlow regime (hook=${forced})`);
  await sample('lodlow', REGIME_S);
  await forceLod(null);
  console.log('baseline-2 regime');
  await sample('base2', REGIME_S);
} catch (e) {
  logline(`PROBE-FAIL ${String(e).slice(0, 200)}`);
} finally {
  try { await closeClient(client); } catch { /* already gone */ }
}

// Aggregate per regime: mean + p90-ish (90th percentile index) per key.
const agg: Record<string, Record<string, number[]>> = {};
for (const r of rows) {
  agg[r.regime] ??= {};
  for (const [k, v] of Object.entries(r.phases)) {(agg[r.regime][k] ??= []).push(v);}
}
const mean = (a: number[]): number => Math.round((a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)) * 100) / 100;
const p90 = (a: number[]): number => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length * 0.9)] ?? 0; };
const report: Record<string, Record<string, { mean: number; p90: number; n: number }>> = {};
for (const [regime, phases] of Object.entries(agg)) {
  report[regime] = {};
  for (const [k, a] of Object.entries(phases)) {
    if (k.startsWith('max:') || KEYS.includes(k) || k === 'player' || k === 'render' || k === 'frame') {
      report[regime][k] = { mean: mean(a), p90, n: a.length };
    }
  }
}
const out = JSON.stringify({ rows: rows.length, detached, report }, null, 1);
logline(out);
console.log(out);
process.exit(0);
