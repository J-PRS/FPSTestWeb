import { launchClient, closeClient } from './browser.ts';

const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
await new Promise((r): void => { setTimeout(r, 180_000); });
const dump = await c.page.evaluate((): unknown => {
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  const orphans = td['ribbonOrphans'] as { count?: number; rows?: unknown[] } | undefined;
  return {
    reapedStale: td['reapedStale'],
    reapedByTag: td['reapedByTag'],
    orphanCount: orphans?.count,
    orphanRows: (orphans?.rows ?? []).slice(0, 6),
    zombiePushes: td['zombiePushes'],
    zombieByTag: td['zombieByTag'],
    zombieHints: td['zombieHints'],
    followJumps: td['followJumps'],
    ribbonRows: (td['ribbons'] as unknown[] ?? []).slice(0, 10),
  };
});
console.log('REAPPROBE ' + JSON.stringify(dump));
await closeClient(c);
process.exit(0);
