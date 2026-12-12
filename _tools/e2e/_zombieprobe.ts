// Zombie-trajectory probe: sustained bot combat on the live server,
// scene census every 10s. Healthy transient classes oscillate in a
// band; zombie classes monotonically grow or step up and never return.
// Verdicts print per class at the end: GROWTH / STEPPED / BOUNDED.
// Run: bun _tools/e2e/_zombieprobe.ts [minutes]
import { launchClient, closeClient } from './browser.ts';

const MINUTES = Number(process.argv[2] ?? 4);
const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1&debug=1';
const client = await launchClient(URL);

type Sample = { t: number; census: Record<string, number>; vfx: Record<string, unknown>; mem: Record<string, unknown>; origin?: { n: number; sig: string } };
const samples: Sample[] = [];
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
        return out;
      })()`);
      samples.push({ t: Math.round((Date.now() - (endAt - MINUTES * 60_000)) / 1000), census: row.census as Record<string, number>, vfx: {}, mem: (row.mem ?? {}) as Record<string, unknown>, origin: row.origin as { n: number; sig: string } | undefined });
    } catch { /* eval race - keep sampling */ }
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
console.log(JSON.stringify({ minutes: MINUTES, samples: samples.length, verdicts, exemplars, originSeries, lastOrigin }, null, 1));
