/** Join-window orphan probe: fresh join, then dense 1s sampling of the
 *  orphan census through the first 15s - the window the roster cannot
 *  cover (two heartbeats to arm) and where entry litter births. Two
 *  rejoins in one process to catch run-to-run variance. */
import { launchClient, closeClient } from './browser.ts';

type Row = { join: number; t: number; orphans: unknown[]; reaped: unknown; reapedBy: unknown };
const rows: Row[] = [];

for (let j = 0; j < 2; j += 1) {
  const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
  const t0 = Date.now();
  for (let i = 0; i < 15; i += 1) {
    await new Promise((r): void => { setTimeout(r, 1000); });
    try {
      const s = await c.page.evaluate((): unknown => {
        const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
        const o = td['ribbonOrphans'] as { rows?: unknown[] } | undefined;
        return { orphans: o?.rows ?? [], reaped: td['reapedStale'], reapedBy: td['reapedByTag'] };
      }) as { orphans: unknown[]; reaped: unknown; reapedBy: unknown };
      if ((s.orphans as unknown[]).length > 0 || rows.length === 0) {
        rows.push({ join: j, t: Math.round((Date.now() - t0) / 1000), ...s });
      } else if (typeof s.reaped === 'number' && s.reaped > 0) {
        rows.push({ join: j, t: Math.round((Date.now() - t0) / 1000), ...s });
      }
    } catch { /* eval race */ }
  }
  await closeClient(c);
}
console.log('JOINPROBE ' + JSON.stringify(rows.slice(0, 40)));
process.exit(0);
