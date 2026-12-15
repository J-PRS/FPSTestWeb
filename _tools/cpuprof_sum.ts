// cpuprof_sum.ts - summarize a V8 .cpuprofile (from `bun --cpu-prof` /
// profload --cpuprof) into self+total sample shares per function.
// Usage: bun _tools/cpuprof_sum.ts CPU.*.cpuprofile [topN] [skipSeconds]
import { readFileSync } from 'node:fs';

const file = process.argv[2]!;
const topN = +(process.argv[3] ?? 40);
const skipSeconds = +(process.argv[4] ?? 0);
const prof = JSON.parse(readFileSync(file, 'utf8')) as {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; hitCount?: number; children?: number[] }[];
  samples?: number[];
  timeDeltas?: number[];
};

const nodes = new Map(prof.nodes.map((n): [number, typeof n] => [n.id, n]));
// hitCount is the profiler's sample count. Do NOT weight it by
// timeDeltas: those deltas are wall time since the previous sample and
// include idle event-loop gaps, so they inflate whatever happens to be
// sampled before an idle stretch. Sample shares are the honest relative
// evidence; absolute CPU cost still needs the harness's cpuPct measure.
//
// Startup contaminates whole-process profiles: log rotation, cert reads,
// and room minting are not steady-state tick cost. When skipSeconds is
// supplied, rebuild counts from the samples/timeDeltas stream instead of
// trusting node hitCount, keeping only samples after that wall offset.
const sampleHits = new Map<number, number>();
let elapsedUs = 0;
let retainedDelta = 0;
const deltas = prof.timeDeltas ?? [];
const samples = prof.samples ?? [];
if (samples.length > 0) {
  for (let i = 0; i < samples.length; i += 1) {
    const delta = deltas[i] ?? 0;
    elapsedUs += delta;
    if (skipSeconds > 0 && elapsedUs < skipSeconds * 1e6) {continue;}
    retainedDelta += delta;
    const id = samples[i]!;
    sampleHits.set(id, (sampleHits.get(id) ?? 0) + 1);
  }
} else {
  for (const n of prof.nodes) {sampleHits.set(n.id, n.hitCount ?? 0);}
  retainedDelta = deltas.reduce((a, b): number => a + b, 0);
}
const hitsOf = (n: (typeof prof.nodes)[0]): number => sampleHits.get(n.id) ?? 0;
const totalDelta = retainedDelta;
const totalSamples = [...sampleHits.values()].reduce((a, b): number => a + b, 0);
const key = (n: (typeof prof.nodes)[0]): string =>
  `${n.callFrame.functionName || '(anon)'}  ${n.callFrame.url.replace(/^.*?(server_bun|shared|client)\//, '$1/')}:${n.callFrame.lineNumber + 1}`;

const selfSamples = new Map<string, number>();
for (const n of prof.nodes) {
  const h = hitsOf(n);
  if (h === 0) {continue;}
  selfSamples.set(key(n), (selfSamples.get(key(n)) ?? 0) + h);
}
// Total samples: walk children accumulating self samples into ancestors'
// subtrees.
const totalSubtree = new Map<string, number>();
const seen = new Set<number>();
const walk = (id: number, acc: string[]): void => {
  const n = nodes.get(id);
  if (!n || seen.has(id)) {return;}
  seen.add(id);
  const k = key(n);
  for (const a of acc) {totalSubtree.set(a, (totalSubtree.get(a) ?? 0) + hitsOf(n));}
  acc.push(k);
  for (const c of n.children ?? []) {walk(c, acc);}
  acc.pop();
};
const roots = prof.nodes.filter((n): boolean =>
  !prof.nodes.some((o): boolean => (o.children ?? []).includes(n.id)));
for (const r of roots) {
  seen.clear();
  walk(r.id, []);
  // root's own samples count toward itself as ancestor too
  totalSubtree.set(key(r), (totalSubtree.get(key(r)) ?? 0) + hitsOf(r));
}

const rows = [...selfSamples.entries()]
  .map(([k, s]): [string, number, number] => [k, s, (totalSubtree.get(k) ?? 0) + s])
  .sort((a, b): number => b[1] - a[1])
  .slice(0, topN);
console.log(`profile ${(totalDelta / 1e6).toFixed(1)}s wall, ${totalSamples} samples${skipSeconds > 0 ? ` after skipping ${skipSeconds}s` : ''} - top ${topN} by self samples:`);
console.log(`${'self%'.padStart(8)} ${'total%'.padStart(8)} ${'self'.padStart(6)} ${'total'.padStart(6)}  function`);
for (const [k, s, t] of rows) {
  const sp = totalSamples > 0 ? (s / totalSamples) * 100 : 0;
  const tp = totalSamples > 0 ? (t / totalSamples) * 100 : 0;
  console.log(`${sp.toFixed(1).padStart(8)} ${tp.toFixed(1).padStart(8)} ${String(s).padStart(6)} ${String(t).padStart(6)}  ${k}`);
}
