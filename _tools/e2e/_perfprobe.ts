// Remote-cost decomposition probe: sample window.__perf phase table at
// 1Hz through three LOD regimes (baseline / forced-low / baseline) on a
// live bot match. The remotes-phase cost delta between regimes splits
// mixer/geometry-detail cost from irreducible per-remote overhead.
// Run: bun _tools/e2e/_perfprobe.ts [seconds-per-regime]
import { launchClient, closeClient } from './browser.ts';
import { appendFileSync } from 'node:fs';

const PROGRESS_LOG = `${process.env.TEMP ?? '/tmp'}/perfprogress.log`;
try { appendFileSync(PROGRESS_LOG, `\n=== run ${new Date().toISOString()} ===\n`); } catch { /* best-effort */ }

const REGIME_S = Number(process.argv[2] ?? 40);
const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1&debug=1';
const client = await launchClient(URL);

type Row = { regime: string; t: number; phases: Record<string, number>; remotes: unknown };
const rows: Row[] = [];

async function sample(regime: string, seconds: number): Promise<void> {
  const endAt = Date.now() + seconds * 1000;
  while (Date.now() < endAt) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const row = await client.page.evaluate(`(() => {
        const p = window.__perf;
        if (typeof p !== 'function') { return null; }
        const phases = p();
        const out = {};
        for (const k of Object.keys(phases ?? {})) { const v = phases[k]; if (typeof v === 'number') { out[k] = Math.round(v * 100) / 100; } }
        return { phases: out, remotes: null };
      })()`);
      if (row?.phases) {
        rows.push({ regime, t: rows.length, phases: row.phases, remotes: row.remotes });
        const rem = row.phases.remotes ?? row.phases.remote ?? '?';
        appendFileSync(PROGRESS_LOG, `${regime} t=${rows.length} remotes=${rem} keys=${Object.keys(row.phases).slice(0, 12).join(',')}\n`);
      }
    } catch { /* transient eval failure - keep sampling */ }
  }
}

try {
  await client.page.waitForFunction('window.__perf', { timeout: 120000 });
  console.log('perf hook live - baseline regime');
  // Let the match spin up before measuring.
  await new Promise((r) => setTimeout(r, 20000));
  await sample('base1', REGIME_S);
  await client.page.evaluate(`(() => { try { window.__forceRemoteLod ? window.__forceRemoteLod(1) : null; } catch {} })()`);
  // setForcedRemoteLod is module-internal - reach it through whatever the
  // page exposes; if nothing, this probe still yields the baseline split.
  console.log('forced-low regime');
  await sample('lodlow', REGIME_S);
  await client.page.evaluate(`(() => { try { window.__forceRemoteLod ? window.__forceRemoteLod(null) : null; } catch {} })()`);
  console.log('baseline-2 regime');
  await sample('base2', REGIME_S);
} finally {
  await closeClient(client);
}

// Aggregate: per regime, mean per phase.
const agg: Record<string, Record<string, number[]>> = {};
for (const r of rows) {
  agg[r.regime] ??= {};
  for (const [k, v] of Object.entries(r.phases)) {
    (agg[r.regime][k] ??= []).push(v);
  }
}
const mean = (a: number[]): number => Math.round((a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)) * 100) / 100;
const report: Record<string, Record<string, number>> = {};
for (const [regime, phases] of Object.entries(agg)) {
  report[regime] = {};
  for (const [k, a] of Object.entries(phases)) { report[regime][k] = mean(a); }
}
console.log(JSON.stringify({ rows: rows.length, report, sampleRows: rows.slice(0, 3) }, null, 1));
