import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
await new Promise((r): void => { setTimeout(r, 75_000); });
const d = await c.page.evaluate((): unknown => {
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  const lines: string[] = [];
  for (const v of Object.values(td)) { if (typeof v === 'string' && v.includes('kfDev')) {lines.push(v);} }
  const kf = td['kf'] as Record<string, unknown> | undefined; return { earlyAlong: kf?.['earlyAlong'], earlyLat: kf?.['earlyLat'], earlyN: kf?.['earlyN'], avg: kf?.['avg'], dist: kf?.['alongDist'], distWt: kf?.['alongDistWt'], distDt: kf?.['alongDistDt'], birthLeadMs: td['birthLeadMs'] };
});
console.log('KFQ ' + JSON.stringify(d));
await closeClient(c);
process.exit(0);
