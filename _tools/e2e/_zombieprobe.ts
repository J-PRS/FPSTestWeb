// Zombie-trajectory probe: sustained bot combat on the live server,
// scene census every 10s. Healthy transient classes oscillate in a
// band; zombie classes monotonically grow or step up and never return.
// Verdicts print per class at the end: GROWTH / STEPPED / BOUNDED.
// Run: bun _tools/e2e/_zombieprobe.ts [minutes]
import { launchClient, closeClient } from './browser.ts';

const MINUTES = Number(process.argv[2] ?? 4);
const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1&debug=1';
const client = await launchClient(URL);

type Sample = { t: number; census: Record<string, number>; vfx: Record<string, unknown>; mem: Record<string, unknown>; origin?: { n: number; sig: string }; leaks?: { orphans: number; scanned: number; total: number } };
const samples: Sample[] = [];
let evalErrOnce = false;
try {
  await client.page.waitForFunction('window.__inspect && window.__inspect.census', { timeout: 120000 });
  console.log('census hook live - sampling');
  const endAt = Date.now() + MINUTES * 60_000;
  while (Date.now() < endAt) {
    await new Promise((r) => setTimeout(r, 10_000));
    try {
      const row = await client.page.evaluate(`(() => {
        const ins = window.__inspect;
        const out = { census: {}, vfx: null, mem: null };
        try {
          const m = ins.census(ins.scene);
          const o = {};
          for (const [k, v] of m.entries()) { o[k] = v; }
          out.census = o;
        } catch (e) { out.census = { err: String(e).slice(0, 60) }; }
        try {
          if (ins.censusExemplars) { out.mem = { exemplars: ins.censusExemplars() }; }
          if (ins.censusOrigin) { out.origin = ins.censusOrigin(); }
        } catch { /* exemplars best-effort */ }
        try {
          const lk = window.__leaks ? window.__leaks() : null;
          if (lk && typeof lk.orphansNow === 'number') { out.leaks = {
            orphans: lk.orphansNow, scanned: lk.tracked, total: lk.convicted, truth: String(lk.disposeTruth ?? ''), hist: (lk.history || []).map((h) => h.orphans),
            // primitives only - raw entries can carry Error objects whose
            // serialization rejects the whole evaluate (probe13: 0 samples).
            top: (lk.topSites || []).slice(0, 6).map((t) => ({ site: String(t.site).slice(0, 140), orphans: t.orphans, kind: String(t.kind) })),
          }; }
        } catch { /* leak census best-effort */ }
        try {
          if (window.__shockLife) { out.shock = window.__shockLife(); }
        } catch { /* shock counters best-effort */ }
        return out;
      })()`);
      const lr = row as { leaks?: { orphans: number; scanned: number; total: number } };
      samples.push({ t: Math.round((Date.now() - (endAt - MINUTES * 60_000)) / 1000), census: row.census as Record<string, number>, vfx: {}, mem: (row.mem ?? {}) as Record<string, unknown>, origin: row.origin as { n: number; sig: string } | undefined, leaks: lr.leaks, shock: (row as { shock?: string }).shock });
    } catch (e) {
      if (!evalErrOnce) { evalErrOnce = true; console.log('eval err:', String(e).slice(0, 200)); }
    }
  }
} finally {
  await closeClient(client);
}

// Trajectory verdicts per class: compare first-third mean vs last-third mean.
const keys = new Set<string>();
for (const s of samples) {for (const k of Object.keys(s.census)) {keys.add(k);}}
const verdicts: { cls: string; first: number; last: number; peak: number; verdict: string; series: string }[] = [];
for (const k of keys) {
  const series = samples.map((s) => (s.census as Record<string, number>)[k] ?? 0);
  const third = Math.max(1, Math.floor(series.length / 3));
  const f = series.slice(0, third).reduce((a, b) => a + b, 0) / third;
  const l = series.slice(-third).reduce((a, b) => a + b, 0) / third;
  const peak = Math.max(...series);
  let verdict = 'BOUNDED';
  if (l > f * 2 + 2) {verdict = 'GROWTH';}
  else if (l > f + 3) {verdict = 'STEPPED';}
  verdicts.push({ cls: k, first: +f.toFixed(1), last: +l.toFixed(1), peak, verdict, series: series.join(',') });
}
verdicts.sort((a, b) => (a.verdict === b.verdict ? b.peak - a.peak : a.verdict < b.verdict ? -1 : 1));
const exemplars = (samples[samples.length - 1]?.mem as { exemplars?: unknown } | undefined)?.exemplars ?? null;
const originSeries = samples.map((s2) => s2.origin?.n ?? -1);
const lastOrigin = samples[samples.length - 1]?.origin ?? null;
const leakSeries = samples.map((sm) => sm.leaks?.orphans ?? -1).filter((n) => n >= 0);
if (leakSeries.length > 1) {
  const growth = leakSeries[leakSeries.length - 1]! - leakSeries[0]!;
  console.log(`leakWatch orphans: ${leakSeries.join(',')} -> growth ${growth} (${growth > 0 ? 'LEAK SUSPECT' : 'FLAT'})`);
}
const lastLeaks = samples[samples.length - 1]?.leaks ?? null;
const firstLeaks = samples.find((sm) => sm.leaks)?.leaks ?? null;
console.log(JSON.stringify({ minutes: MINUTES, samples: samples.length, verdicts, exemplars, originSeries, lastOrigin, lastLeaks, firstLeaks, shockSeries: samples.map((s3) => (s3 as { shock?: string }).shock ?? null) }, null, 1));
