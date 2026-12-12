/** Starvation repro probe: CPU-throttled client + periodic orphan sampling.
 *  Steady-state probes measure zero orphans; the 180s starved soak measured
 *  ~0.5/s but the reaper ate the evidence before the end-of-soak dump.
 *  Sampling every 4s catches orphans mid-life with positions/timing, and
 *  the CDP CPU throttle makes the starved-backlog interleaving
 *  deterministic instead of machine-load-dependent. */
import { launchClient, closeClient } from './browser.ts';

const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
const cdp = await c.page.createCDPSession();
await cdp.send('Emulation.setCPUThrottlingEnabled', { rate: 6 });

type Sample = { t: number; orphans: unknown[]; reaped: unknown; zpush: unknown };
const samples: Sample[] = [];
const t0 = Date.now();
for (let i = 0; i < 37; i += 1) {
  await new Promise((r): void => { setTimeout(r, 4000); });
  try {
    const s = await c.page.evaluate((): unknown => {
      const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
      const o = td['ribbonOrphans'] as { rows?: unknown[] } | undefined;
      return { orphans: o?.rows ?? [], reaped: td['reapedStale'], zpush: td['zombiePushes'] };
    }) as { orphans: unknown[]; reaped: unknown; zpush: unknown };
    samples.push({ t: Math.round((Date.now() - t0) / 1000), ...s });
  } catch { samples.push({ t: Math.round((Date.now() - t0) / 1000), orphans: ['evalfail'], reaped: -1, zpush: -1 }); }
}
console.log('STARVEPROBE ' + JSON.stringify(samples.filter((s) => (s.orphans as unknown[]).length > 0 || s.reaped !== 0).slice(0, 30)));
console.log('STARVEPROBE-SUMMARY ' + JSON.stringify(samples.map((s) => ({ t: s.t, n: (s.orphans as unknown[]).length, reaped: s.reaped }))));
await closeClient(c);
process.exit(0);
