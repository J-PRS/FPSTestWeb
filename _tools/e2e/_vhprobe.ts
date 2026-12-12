import { launchClient, closeClient } from './browser.ts';

// Victimhit lane verification: the autopilot bot fights in headhunt-1
// for 90s, then we read the flattened victimhit census. noshell counts
// replication gaps (shell invisible when its hit landed); over2 counts
// WYSIWYG breaks (shell >2m from the victim at hit time).
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
await new Promise((r): void => { setTimeout(r, 90_000); });
const dump = await c.page.evaluate((): unknown => {
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  return { vh: td['vh'], reapedStale: td['reapedStale'], zombiePushes: td['zombiePushes'] };
});
console.log('VHPROBE ' + JSON.stringify(dump));
await closeClient(c);
process.exit(0);
