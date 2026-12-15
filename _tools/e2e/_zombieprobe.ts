// Zombie-trajectory probe: sustained bot combat on the live server,
// scene census every 10s. Healthy transient classes oscillate in a
// band; zombie classes monotonically grow or step up and never return.
// Verdicts print per class at the end: GROWTH / STEPPED / BOUNDED.
// Run: bun _tools/e2e/_zombieprobe.ts [minutes]
import { launchClient, closeClient } from './browser.ts';
import { appendFileSync } from 'node:fs';

// Per-sample progress lands on disk immediately - stdout is block-buffered
// when redirected, so a slow/stuck probe used to hold every measurement
// hostage until exit (and lose it all to a kill).
const PROGRESS_LOG = `${process.env.TEMP ?? '/tmp'}/zpprogress.log`;
try { appendFileSync(PROGRESS_LOG, `\n=== run ${new Date().toISOString()} ===\n`); } catch { /* best-effort */ }

const MINUTES = Number(process.argv[2] ?? 4);
// Default to the isolated probe server, never JP's live :8000 game. Pass
// ZOMBIE_URL explicitly when a live-server measurement is intentional.
// Force ws by default: this probe measures scene/resource lifetime, not
// transport resilience, and headless WebTransport sessions have been
// observed dying mid-probe while the client keeps predicting locally.
const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8002&bots=8&autopilot=1&debug=1&leakscan=5&net=ws';
const client = await launchClient(URL);

type Sample = { t: number; census: Record<string, number>; vfx: Record<string, unknown>; mem: Record<string, unknown>; origin?: { n: number; sig: string }; leaks?: { orphans: number; scanned: number; total: number }; shock?: string; gpu?: { geo: number; tex: number; progs: number }; vmmerge?: unknown };
const samples: Sample[] = [];
let evalErrOnce = false;
try {
  await client.page.waitForFunction('window.__inspect && window.__inspect.census', { timeout: 120000 });
  console.log('census hook live - sampling');
  const endAt = Date.now() + MINUTES * 60_000;
  while (Date.now() < endAt) {
    // 5s cadence: a 60s probe still leaves nine post-warmup samples,
    // enough for the floor-of-thirds verdict to separate a ratchet from
    // ordinary combat intensity. 10s sampling made one-minute probes
    // compare single samples and cry wolf on active explosions.
    await new Promise((r) => setTimeout(r, 5_000));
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
            orphans: lk.orphansNow, scanned: lk.tracked, total: lk.convicted, truth: String(lk.disposeTruth ?? ''), hist: (lk.history || []).map((h) => ({ t: Math.round(h.t), orphans: h.orphans, convicted: h.convicted ?? h.orphans })),
            // primitives only - raw entries can carry Error objects whose
            // serialization rejects the whole evaluate (probe13: 0 samples).
            exemplars: lk.exemplars || [],
            examples: (lk.orphanExamples || []).slice(0, 6).map((x) => ({ kind: String(x.kind), print: String(x.print).slice(0, 120), site: String(x.site).slice(0, 300), carriers: x.carriers, carrier: String(x.carrier).slice(0, 180), birthCarrier: String(x.birthCarrier).slice(0, 180), resourceRetained: x.resourceRetained === true })),
            top: (lk.topSites || []).slice(0, 6).map((t) => ({ site: String(t.site).slice(0, 300), orphans: t.orphans, kind: String(t.kind) })),
          }; }
        } catch { /* leak census best-effort */ }
        try {
          const ri = window.__renderer && window.__renderer.info;
          if (ri) { out.gpu = { geo: ri.memory.geometries, tex: ri.memory.textures, progs: (ri.programs || []).length }; }
        } catch { /* gpu census best-effort */ }
        try {
          if (window.__shockLife) { out.shock = window.__shockLife(); }
        } catch { /* shock counters best-effort */ }
        try {
          const td = window.__trailDump && window.__trailDump();
          if (td && td.vmmerge) { out.vmmerge = td.vmmerge; }
        } catch { /* vmmerge counters best-effort */ }
        return out;
      })()`);
      const rr = row as { census?: Record<string, number>; mem?: Record<string, unknown>; origin?: { n: number; sig: string }; leaks?: { orphans: number; scanned: number; total: number } };
      samples.push({ t: Math.round((Date.now() - (endAt - MINUTES * 60_000)) / 1000), census: rr.census ?? {}, vfx: {}, mem: rr.mem ?? {}, origin: rr.origin, leaks: rr.leaks, shock: (row as { shock?: string }).shock, gpu: (row as { gpu?: { geo: number; tex: number; progs: number } }).gpu, vmmerge: (row as { vmmerge?: unknown }).vmmerge });
      try {
        const sN = samples[samples.length - 1]!;
        appendFileSync(PROGRESS_LOG, `t=${sN.t} geo=${sN.gpu?.geo ?? '?'} tex=${sN.gpu?.tex ?? '?'} progs=${sN.gpu?.progs ?? '?'} orphans=${sN.leaks?.orphans ?? '?'}\n`);
      } catch { /* progress best-effort */ }
    } catch (e) {
      if (!evalErrOnce) { evalErrOnce = true; console.log('eval err:', String(e).slice(0, 200)); }
    }
  }
  // The leak scanner runs on its own phase, so its newest history row can
  // postdate the last 5s census sample. Refresh only the leak row once
  // before closing; otherwise the verdict reads a scan whose forensic
  // examples were never captured and TRANSIENT-OPEN is unactionable.
  try {
    const finalLeaks = await client.page.evaluate(`(() => {
      const lk = window.__leaks ? window.__leaks() : null;
      if (!lk || typeof lk.orphansNow !== 'number') {return null;}
      return {
        orphans: lk.orphansNow, scanned: lk.tracked, total: lk.convicted, truth: String(lk.disposeTruth ?? ''), hist: (lk.history || []).map((h) => ({ t: Math.round(h.t), orphans: h.orphans, convicted: h.convicted ?? h.orphans })),
        exemplars: lk.exemplars || [],
        examples: (lk.orphanExamples || []).slice(0, 6).map((x) => ({ kind: String(x.kind), print: String(x.print).slice(0, 120), site: String(x.site).slice(0, 300), carriers: x.carriers, carrier: String(x.carrier).slice(0, 180), birthCarrier: String(x.birthCarrier).slice(0, 180), resourceRetained: x.resourceRetained === true })),
        top: (lk.topSites || []).slice(0, 6).map((t) => ({ site: String(t.site).slice(0, 300), orphans: t.orphans, kind: String(t.kind) })),
      };
    })()`);
    const last = samples[samples.length - 1];
    if (last && finalLeaks) {last.leaks = finalLeaks as Sample['leaks'];}
  } catch { /* final forensic refresh best-effort */ }
} finally {
  await closeClient(client);
}

// Trajectory verdicts per class. The zombie signature is a ratcheting
// FLOOR, not a rising mean: bounded churn always returns to baseline
// between fights, so its minimum in the last third sits at the early
// level; accumulation never comes back down. Mean-of-thirds cried wolf
// on intensity-scaled classes (shockDome/Sprite "GROWTH" was fights
// heating up late in the match, not leakage).
const keys = new Set<string>();
for (const s of samples) {for (const k of Object.keys(s.census)) {keys.add(k);}}
// Hard pool caps owned by design. terrainCdlod entries are reused as a
// high-watermark mesh pool (MAX_NODES in terrainCdlod.ts): first travel
// into rough/ distant ground can step the mounted count upward, but the
// entries cannot accumulate past the cap and hidden entries are reused,
// not zombie garbage. Treat exceeding the cap as the real failure.
const DESIGN_CAPS: Record<string, number> = { terrainCdlod: 400 };
const verdicts: { cls: string; first: number; last: number; peak: number; floorRise: number; verdict: string; series: string }[] = [];
for (const k of keys) {
  // Drop the 15s join ramp: aggregate classes (Mesh) warm up from zero and
  // their first-third floor is meaningless until the world is populated.
  const series = samples.map((s) => (s.census as Record<string, number>)[k] ?? 0).slice(3);
  const third = Math.max(1, Math.floor(series.length / 3));
  const firstT = series.slice(0, third);
  const lastT = series.slice(-third);
  const f = firstT.reduce((a, b) => a + b, 0) / third;
  const l = lastT.reduce((a, b) => a + b, 0) / third;
  const peak = Math.max(...series);
  const floorRise = Math.min(...lastT) - Math.min(...firstT);
  // Elevated plateaus are not convictions: continuous combat can hold a
  // transient class high for the whole final third (active debris, a live
  // body after a dead streak). The automatic signature is a floor that is
  // STILL climbing inside the final third; single-step retention needs the
  // owner cross-checks/leakWatch evidence, not census intensity guessing.
  const lateClimbing = lastT.every((v, i) => i === 0 || v >= lastT[i - 1]!) && lastT[lastT.length - 1]! > lastT[0]!;
  let verdict = 'BOUNDED';
  const designCap = DESIGN_CAPS[k];
  if (designCap !== undefined) {
    verdict = peak > designCap ? 'OVERCAP' : 'BOUNDED';
  } else if (lateClimbing && floorRise >= Math.max(4, peak * 0.3) && l > f + 2) {verdict = 'GROWTH';}
  else if (lateClimbing && floorRise >= 3 && l > f + 2) {verdict = 'STEPPED';}
  verdicts.push({ cls: k, first: +f.toFixed(1), last: +l.toFixed(1), peak, floorRise, verdict, series: series.join(',') });
}
verdicts.sort((a, b) => (a.verdict === b.verdict ? b.peak - a.peak : a.verdict < b.verdict ? -1 : 1));
const exemplars = (samples[samples.length - 1]?.mem as { exemplars?: unknown } | undefined)?.exemplars ?? null;
const originSeries = samples.map((s2) => s2.origin?.n ?? -1);
const lastOrigin = samples[samples.length - 1]?.origin ?? null;
type LeakScan = { t: number; orphans: number; convicted?: number };
const lastLeakSample = [...samples].reverse().find((sm) => sm.leaks);
const rawHist = (lastLeakSample?.leaks as { hist?: (LeakScan | number)[] } | undefined)?.hist ?? [];
// leakWatch production scans on a 20s cadence; this probe opts into
// ?leakscan=5 so a 60s run has enough independent scans. Sampling
// `orphansNow` every 5s can still repeat the same scan near boot/clock
// skew, so the scan timestamps remain the real evidence series.
const leakScans: LeakScan[] = rawHist.map((h) => typeof h === 'number' ? { t: 0, orphans: h } : h)
  .filter((h, i, arr) => h.t !== 0 && arr.findIndex((x) => x.t === h.t) === i);
let leakVerdict = 'NO-SCANS';
if (leakScans.length > 0) {
  // Raw orphans count carrier-live load/frustum transients; convicted
  // rows require persistence across three scanner passes. A real leak
  // cannot resolve itself, so convicted is the proof series.
  const leakSeries = leakScans.map((h) => h.convicted ?? h.orphans);
  const growth = leakSeries[leakSeries.length - 1]! - leakSeries[0]!;
  const strictRise = leakSeries.every((v, i) => i === 0 || v > leakSeries[i - 1]!);
  let floorRise = 0;
  if (leakSeries.length >= 3) {
    const third = Math.max(1, Math.floor(leakSeries.length / 3));
    const midFloor = Math.min(...leakSeries.slice(third, third * 2));
    const lateFloor = Math.min(...leakSeries.slice(-third));
    floorRise = lateFloor - midFloor;
  }
  // Production conservatism is wall-time-based (~140s of strict scanner
  // growth at 20s cadence). The probe deliberately compresses cadence to
  // 5s; pooled retention is explicitly owned now, so strict growth across
  // accelerated scans is meaningful probe evidence rather than repeated
  // reads of one scanner step.
  const finalConvicted = leakSeries[leakSeries.length - 1]!;
  const finalRaw = leakScans[leakScans.length - 1]!.orphans;
  leakVerdict = leakScans.length < 5 ? 'INSUFFICIENT-SCANS'
    : strictRise && growth >= 20 ? 'LEAK SUSPECT'
      : finalConvicted > 0 ? 'CONVICTED-RESIDUE'
        : finalRaw > 0 ? 'TRANSIENT-OPEN'
          : floorRise >= 8 ? 'WARMUP/INCONCLUSIVE' : 'FLAT';
  console.log(`leakWatch scans: raw ${leakScans.map((h) => `${h.orphans}@${Math.round(h.t / 1000)}s`).join(',')} | convicted ${leakScans.map((h) => `${h.convicted ?? h.orphans}@${Math.round(h.t / 1000)}s`).join(',')} -> growth ${growth}, floorRise ${floorRise} (${leakVerdict})`);
}
const lastLeaks = samples[samples.length - 1]?.leaks ?? null;
const firstLeaks = samples.find((sm) => sm.leaks)?.leaks ?? null;
// Per-sample top-site snapshots - reconstructs the growth shape of each
// convicted site across the run (first/lastLeaks alone can't separate a
// ratcheting site from churn noise).
const siteSeries = samples.map((s4) => ((s4.leaks as { top?: { site: string; orphans: number; kind: string }[] } | undefined)?.top ?? []).map((t) => ({ site: String(t.site).slice(-50), orphans: t.orphans, kind: t.kind })));
// GPU-truth series: renderer.info memory is the only count that answers
// "is stuff sticking around on the GPU" - the leakWatch orphan census
// counts JS-side owned-off-scene resources (retention noise incl. the
// deliberate offscreen-detach optimization), which is a different question.
const gpuSeries = samples.map((s5) => s5.gpu ?? null).filter((g) => g !== null);
if (gpuSeries.length > 1) {
  console.log(`GPU geo: ${gpuSeries.map((g) => g!.geo).join(',')}`);
  console.log(`GPU tex: ${gpuSeries.map((g) => g!.tex).join(',')}`);
  console.log(`GPU progs: ${gpuSeries.map((g) => g!.progs).join(',')}`);
}
const vmmergeSeries = samples.map((s6) => s6.vmmerge ?? null);
console.log(JSON.stringify({ minutes: MINUTES, samples: samples.length, verdicts, exemplars, originSeries, lastOrigin, lastLeaks, firstLeaks, leakScans, leakVerdict, siteSeries, vmmergeFirst: vmmergeSeries.find((v) => v !== null) ?? null, vmmergeLast: [...vmmergeSeries].reverse().find((v) => v !== null) ?? null, shockSeries: samples.map((s3) => s3.shock ?? null) }, null, 1));
