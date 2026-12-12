import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
let pkDesync = 0; let pkPersist = 0; let noshellWarn = 0;
c.page.on('console', (m): void => {
  const t = m.text();
  if (t.includes('PICKUP DESYNC')) {pkDesync += 1; if (t.includes('persistent')) {pkPersist += 1;} }
  if (t.includes('noshell')) {noshellWarn += 1;}
});
await new Promise((r): void => { setTimeout(r, 100_000); });
const d = await c.page.evaluate((): unknown => {
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  const kf = (td['kf'] ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { earlyAlong: kf['earlyAlong'], earlyN: kf['earlyN'], birthLeadMs: td['birthLeadMs'] };
  for (const [k, v] of Object.entries(td)) {
    if (typeof v === 'string') {
      if (v.startsWith('jerks')) {out['jerks'] = v.slice(0, 160);}
      if (v.startsWith('victimhit')) {out['victimhit'] = v.slice(0, 200);}
      if (v.startsWith('pickups:')) {out['pickups'] = v.slice(0, 200);}
      if (v.includes('zombie')) {out['zombie'] = v.slice(0, 140);}
    }
  }
  return out;
});
console.log('LANES ' + JSON.stringify(d));
console.log('LANES-WARNS pkDesync=' + pkDesync + ' pkPersistent=' + pkPersist + ' noshell=' + noshellWarn);
await closeClient(c);
process.exit(0);
