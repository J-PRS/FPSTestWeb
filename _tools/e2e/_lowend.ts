/** _lowend.ts - chromebook-class validation probe. CDP CPU throttling
 *  (4x slowdown) on a live autopilot session: does the auto-quality
 *  ladder engage, and where does fps stabilize? Samples rAF deltas in
 *  three phases: baseline (unthrottled), throttled, recovered. */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const arg = (k: string, d: string): string => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.split('=')[1]! : d;
};
const RATE = Number(arg('rate', '4'));
const PHASE_S = 40;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const stack = await upStack();
const c = await launchClient(stack.clientUrl(`&room=e2elowend&bots=10&mode=dm&map=broadside&autopilot=1`));

type Stats = { fps: number; medianMs: number; p95Ms: number; n: number };
async function sampleWindow(secs: number): Promise<Stats> {
  await c.page.evaluate(`window.__frames = []`);
  await sleep(secs * 1000);
  const deltas = (await c.page.evaluate(`window.__frames`)) as number[];
  deltas.sort((a, b) => a - b);
  const n = deltas.length;
  const q = (p: number) => deltas[Math.min(n - 1, Math.floor(n * p))]!;
  return {
    fps: +(1000 / (deltas.reduce((s, d) => s + d, 0) / n)).toFixed(1),
    medianMs: +q(0.5).toFixed(2),
    p95Ms: +q(0.95).toFixed(2),
    n,
  };
}

try {
  await c.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await c.waitFor(`window.__botpilot`, 20000).catch(() => {});
  await c.page.evaluate(`(() => {
    window.__frames = [];
    let last = performance.now();
    const loop = (t) => { window.__frames.push(t - last); last = t; requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  })()`);
  // Boot warmup covers shader compile; skip it or it poisons the baseline.
  await sleep(12000);

  const cdp = await c.page.createCDPSession();

  const base = await sampleWindow(PHASE_S);
  console.log(`baseline  (1x): fps=${base.fps} median=${base.medianMs}ms p95=${base.p95Ms}ms n=${base.n}`);

  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
  console.log(`throttle ${RATE}x engaged - sampling ${PHASE_S}s (auto-quality ladder should step down)`);
  const throt = await sampleWindow(PHASE_S);
  console.log(`throttled (${RATE}x): fps=${throt.fps} median=${throt.medianMs}ms p95=${throt.p95Ms}ms n=${throt.n}`);

  // Second throttled window: has the ladder had time to fully engage?
  const throt2 = await sampleWindow(PHASE_S);
  console.log(`throttled+ (${RATE}x, settled): fps=${throt2.fps} median=${throt2.medianMs}ms p95=${throt2.p95Ms}ms n=${throt2.n}`);

  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const rec = await sampleWindow(Math.floor(PHASE_S / 2));
  console.log(`recovered (1x): fps=${rec.fps} median=${rec.medianMs}ms p95=${rec.p95Ms}ms n=${rec.n}`);
} finally { await closeClient(c); await stack.down(); }
