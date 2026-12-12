import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
let desyncs = 0;
c.page.on('console', (m): void => { if (m.text().includes('PICKUP DESYNC')) {desyncs += 1;} });
await new Promise((r): void => { setTimeout(r, 90_000); });
const d = await c.page.evaluate((): unknown => {
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  const lines: string[] = [];
  for (const v of Object.values(td)) { if (typeof v === 'string' && v.startsWith('pickups:')) {lines.push(v);} }
  return { lines, desyncs: -1 };
});
console.log('PICKQ ' + JSON.stringify(d) + ' desyncWarns=' + desyncs);
await closeClient(c);
process.exit(0);
