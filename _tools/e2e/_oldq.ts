import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
await new Promise((r): void => { setTimeout(r, 90_000); });
const d = await c.page.evaluate((): unknown => {
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  const out: Record<string, unknown> = { pk: td['pickups'] };
  for (const v of Object.values(td)) {
    if (typeof v === 'string' && v.startsWith('oldest')) {out['oldest'] = v.slice(0, 200);}
    if (typeof v === 'string' && v.startsWith('projectiles:')) {out['projs'] = v;}
  }
  return out;
});
console.log('OLDQ ' + JSON.stringify(d));
await closeClient(c);
process.exit(0);
