import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
await new Promise((r): void => { setTimeout(r, 45_000); });
const d = await c.page.evaluate((): unknown => {
  const gd = (window as unknown as { __gdStats?: unknown }).__gdStats;
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  return { gdStats: gd, vhExcessN: (td['vh'] as { excessN?: number } | undefined)?.excessN, vhN: (td['vh'] as { n?: number } | undefined)?.n };
});
console.log('GDQ ' + JSON.stringify(d));
await closeClient(c);
process.exit(0);
