/** _heapprof.ts - allocation-sampling heap profile of a live botpilot
 *  session. CDP HeapProfiler sampling attributes retained bytes per
 *  allocation callsite - the direct answer to "what retains memory".
 *    E2E_GPU=1 bun _tools/e2e/_heapprof.ts [warmsecs] [samplesecs]
 */
import { launchClient, closeClient } from './browser.ts';

const WARM = Number(process.argv[2] ?? 60);
const SAMPLE = Number(process.argv[3] ?? 120);
const SERVER = process.env.PILOT_SERVER ?? 'play.jprice.app';
const url = `http://localhost:5400/?server=${SERVER}&room=pilotprobe&map=${process.argv[4] ?? 'broadside'}&mode=ctf&autopilot=1`;
console.log(`heapprof -> warm ${WARM}s then sample ${SAMPLE}s`);
const c = await launchClient(url);
try {
  await c.waitFor(`window.__botpilot`, 20000);
  console.log('pilot armed - warming');
  await new Promise((r): void => { setTimeout(r, WARM * 1000); });
  const cdp = await c.page.createCDPSession();
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.startSampling', { samplingInterval: 32768 });
  console.log(`sampling ${SAMPLE}s...`);
  await new Promise((r): void => { setTimeout(r, SAMPLE * 1000); });
  type ProfNode = { callFrame: { functionName: string; url: string; lineNumber: number }; selfSize: number; children?: ProfNode[] };
  const res = await cdp.send('HeapProfiler.stopSampling') as { profile: { head: ProfNode } };
  await cdp.send('HeapProfiler.disable');
  // Sampling profile is a TREE under head (children inline), not a flat
  // node list - walk it, summing selfSize per callsite.
  const bySite = new Map<string, number>();
  let total = 0;
  const walk = (n: ProfNode): void => {
    if (n.selfSize > 0) {
      total += n.selfSize;
      const f = n.callFrame;
      const u = f.url.replace(/^https?:\/\/[^/]+/, '').replace(/\?t=\d+/, '');
      const key = `${f.functionName || '(anon)'} @ ${u}:${f.lineNumber}`;
      bySite.set(key, (bySite.get(key) ?? 0) + n.selfSize);
    }
    for (const ch of n.children ?? []) {walk(ch);}
  };
  walk(res.profile.head);
  console.log(`=== heapprof: ${(total / 1048576).toFixed(1)}MB sampled-retained, top sites:`);
  for (const [k, sz] of [...bySite.entries()].sort((a, b): number => b[1] - a[1]).slice(0, 18)) {
    console.log(`${(sz / 1048576).toFixed(1)}MB ${k.slice(0, 150)}`);
  }
} finally {
  await closeClient(c);
}
