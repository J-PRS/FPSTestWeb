import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
const warns: string[] = [];
c.page.on('console', (m): void => { const t = m.text(); if (t.includes('PICKUP DESYNC')) {warns.push(t.slice(0, 400));} });
await new Promise((r): void => { setTimeout(r, 100_000); });
const d = await c.page.evaluate((): unknown => {
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  return { pk: td['pickups'], shells: td['shells'] ? JSON.stringify(td['shells']).slice(0, 300) : undefined };
});
console.log('LANES2 ' + JSON.stringify(d));
console.log('LANES2-WARNS n=' + warns.length);
for (const w of warns.slice(0, 3)) {console.log('W ' + w);}
await closeClient(c);
process.exit(0);
