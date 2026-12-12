/** Starvation probe via machine CPU pressure: busy-loop hogs compete with
 *  the probe chrome for cores, reproducing the natural starved-backlog
 *  conditions (wireAge seconds behind, burst processing) deterministically.
 *  Hogs die with this process. */
import { spawn } from 'node:child_process';
import { launchClient, closeClient } from './browser.ts';

const hogs = Array.from({ length: 8 }, () => spawn('bun', ['-e', 'while(1){}'], { stdio: 'ignore' }));
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');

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
for (const h of hogs) {h.kill();}
console.log('STARVEPROBE ' + JSON.stringify(samples.filter((s) => (s.orphans as unknown[]).length > 0).slice(0, 12)));
console.log('STARVEPROBE-SUMMARY ' + JSON.stringify(samples.map((s) => ({ t: s.t, n: (s.orphans as unknown[]).length, reaped: s.reaped }))));
await closeClient(c);
process.exit(0);
