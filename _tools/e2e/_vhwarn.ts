import { launchClient, closeClient } from './browser.ts';

// Victimhit-big warn capture: the warns already carry wt/src/d and apply
// the full judgeability logic (aoe-aware threshold, multi-stage/melee
// exclusions, kb/respawn suppression) - they ARE the meaningful signal.
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
const warns: string[] = [];
c.page.on('console', (m) => {
  const t = m.text();
  if (t.includes('victimhit-big') || t.includes('exact-miss')) {warns.push(t.slice(0, 220));}
});
await new Promise((r): void => { setTimeout(r, 90_000); });
const dump = await c.page.evaluate((): unknown => {
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  return { vh: td['vh'] };
});
console.log('VHWARN ' + JSON.stringify({ vh: (dump as { vh?: unknown }).vh, warns: warns.slice(0, 25), warnCount: warns.length }));
await closeClient(c);
process.exit(0);
