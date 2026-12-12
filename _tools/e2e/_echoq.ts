import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
await new Promise((r): void => { setTimeout(r, 60_000); });
const d = await c.page.evaluate((): unknown => {
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  return { echoTransitMs: td['echoTransitMs'], echoN: td['echoN'], vh: td['vh'], fps: td['fps'] };
});
console.log('ECHOQ ' + JSON.stringify(d));
await closeClient(c);
process.exit(0);
