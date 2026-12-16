// CPU-profile probe - joins the live brawl, records a V8 sampling
// profile through the CDP, then aggregates SELF time by function+url.
// Answers "which function owns the render/fx/player lanes" exactly,
// no guessing, no instrumentation. Scratch probe, not a gate.
// Run: E2E_GPU=1 bun _tools/e2e/_cpuprof.ts [seconds]
import { launchClient, closeClient } from './browser.ts';

const SECS = Number(process.argv[2] ?? 30);
const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1';

const client = await launchClient(URL, { preload: "localStorage.setItem('fps-autoq','false')" });
await new Promise((r) => setTimeout(r, 12000)); // warmup past join compile

const cdp = await client.page.createCDPSession();
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
await cdp.send('Profiler.start');
console.log(`profiling ${SECS}s`);
await new Promise((r) => setTimeout(r, SECS * 1000));
const { profile } = await cdp.send('Profiler.stop') as { profile: {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; hitCount: number; children?: number[] }[];
  samples: number[]; timeDeltas: number[];
}};

interface Agg { self: number; fn: string }
const selfTime = new Map<number, number>();
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
// timeDeltas[i] is the dwell at samples[i]
const sampleCount = new Map<number, number>();
for (const s of profile.samples) { sampleCount.set(s, (sampleCount.get(s) ?? 0) + 1); }
for (const n of profile.nodes) {
  const hits = sampleCount.get(n.id) ?? 0;
  if (hits > 0) { selfTime.set(n.id, hits); }
}
const agg = new Map<string, number>();
let totalHits = 0;
for (const [id, hits] of selfTime) {
  const n = byId.get(id)!;
  totalHits += hits;
  const cf = n.callFrame;
  const name = cf.functionName || '(anon)';
  // Line-level identity: overloaded names (update/render/tick) attribute
  // to their real owner instead of merging into one vague bucket.
  const key = `${name}@${cf.lineNumber}`;
  agg.set(key, (agg.get(key) ?? 0) + hits);
}
const sorted = [...agg.entries()].toSorted((a, b) => b[1] - a[1]);
console.log(`total samples: ${totalHits}`);
for (const [fn, hits] of sorted.slice(0, 45)) {
  console.log(`${(hits / totalHits * 100).toFixed(1).padStart(5)}% ${fn}`);
}
await closeClient(client);
