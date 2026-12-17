// Production combat probe: one real headless browser client on the live
// game, autopiloting with an optional pinned weapon. Prints the same
// parity/network evidence Alt+Q carries, without screenshots or window focus.
// Usage: bun _tools/prodcombatprobe.ts [seconds] [slotIndex] [extraQuery] [room]
import { closeClient, launchClient } from './e2e/browser.ts';

const secs = Number(process.argv[2] ?? 35);
const pin = process.argv[3] ?? '15';
const extra = process.argv[4] ?? '';
const room = process.argv[5] ?? '';
const path = room ? `/s/${encodeURIComponent(room)}` : '/quickjoin';
const url = `https://anabatic.gg${path}?debug=1&net=wt&autopilot=1&seekenemy=1&pinweap=${pin}${extra}`;

const c = await launchClient(url, { preload: `window.__hitvisEvents=[];window.__hitvisEvent=(e)=>{window.__hitvisEvents.push(e);if(window.__hitvisEvents.length>160)window.__hitvisEvents.shift()};` });
try {
  await c.page.waitForFunction('window.__pilotProbe && window.__pilotProbe().connected', { timeout: 60000 });
  const connectedAt = Date.now();
  await new Promise((resolve) => setTimeout(resolve, secs * 1000));
  const result = await c.page.evaluate(`(async () => {
    const lines = await Promise.resolve(window.__parityDump?.() ?? []);
    const pilot = window.__pilotProbe?.() ?? null;
    const demos = performance.getEntriesByType('resource')
      .filter((e) => e.name.includes('/demos/stream'))
      .slice(-6)
      .map((e) => ({ at: Math.round(e.startTime), duration: Math.round(e.duration), bytes: e.transferSize ?? -1 }));
    return { lines, pilot, demos, demoStats: window.__demoStreamStats ?? null, hitvisEvents: window.__hitvisEvents ?? [], now: performance.now() };
  })()`) as { lines: string[]; pilot: Record<string, unknown> | null; demos: Record<string, number>[]; demoStats: Record<string, unknown> | null; hitvisEvents: Record<string, unknown>[]; now: number };
  const keep = /^(nethist90s|connected|netprobe|hitvis|  hitvis|victimhit|  victimhit|victimhit-worst|  victimhit-worst|echoes|  echoes|bind-splice|  bind-splice|shell-traj|  shell-traj|wiregap|  wiregap|parity|  parity)/;
  console.log('PROBE ' + JSON.stringify({ secs, pin, connectedMs: Date.now() - connectedAt, perfNow: Math.round(result.now), pilot: result.pilot, demos: result.demos, demoStats: result.demoStats, hitvisEvents: result.hitvisEvents.slice(-24) }));
  for (const line of result.lines) {
    if (keep.test(line) || /ammo dry|drop\.ammo|shotRejected/i.test(line)) {console.log(line);}
  }
  const hit = result.lines.find((line) => line.includes('hitvis:'));
  if (!hit) {console.log('PROBE WARN no hitvis line');}
} finally {
  await closeClient(c);
}
