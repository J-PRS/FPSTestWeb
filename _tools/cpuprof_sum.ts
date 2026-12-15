// cpuprof_sum.ts - summarize a V8 .cpuprofile (from `bun --cpu-prof` /
// profload --cpuprof) into self+total sample shares per function.
// Usage: bun _tools/cpuprof_sum.ts server_bun/CPU.*.cpuprofile [topN]
import { readFileSync } from 'node:fs';

const file = process.argv[2]!;
const topN = +(process.argv[3] ?? 40);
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
const totalDelta = (prof.timeDeltas ?? []).reduce((a, b): number => a + b, 0);
const totalSamples = prof.nodes.reduce((a, n): number => a + (n.hitCount ?? 0), 0);
const key = (n: (typeof prof.nodes)[0]): string =>
  `${n.callFrame.functionName || '(anon)'}  ${n.callFrame.url.replace(/^.*?(server_bun|shared|client)\//, '$1/')}:${n.callFrame.lineNumber + 1}`;

const selfSamples = new Map<string, number>();
for (const n of prof.nodes) {
  const h = n.hitCount ?? 0;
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
  for (const a of acc) {totalSubtree.set(a, (totalSubtree.get(a) ?? 0) + (n.hitCount ?? 0));}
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
  totalSubtree.set(key(r), (totalSubtree.get(key(r)) ?? 0) + (r.hitCount ?? 0));
}

const rows = [...selfSamples.entries()]
  .map(([k, s]): [string, number, number] => [k, s, (totalSubtree.get(k) ?? 0) + s])
  .sort((a, b): number => b[1] - a[1])
  .slice(0, topN);
console.log(`profile ${(totalDelta / 1e6).toFixed(1)}s wall, ${totalSamples} samples - top ${topN} by self samples:`);
console.log(`${'self%'.padStart(8)} ${'total%'.padStart(8)} ${'self'.padStart(6)} ${'total'.padStart(6)}  function`);
for (const [k, s, t] of rows) {
  const sp = totalSamples > 0 ? (s / totalSamples) * 100 : 0;
  const tp = totalSamples > 0 ? (t / totalSamples) * 100 : 0;
  console.log(`${sp.toFixed(1).padStart(8)} ${tp.toFixed(1).padStart(8)} ${String(s).padStart(6)} ${String(t).padStart(6)}  ${k}`);
}
