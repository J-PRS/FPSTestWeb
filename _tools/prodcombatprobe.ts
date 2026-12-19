// Production combat probe: one real headless browser client on the live
// game, autopiloting with an optional pinned weapon. Prints the same
// parity/network evidence Alt+Q carries, without screenshots or window focus.
// Usage: bun _tools/prodcombatprobe.ts [seconds] [slotIndex] [extraQuery] [room]
// PROBE_REPORT_EVERY=30 emits live snapshots instead of only one end-of-run dump.
import { closeClient, launchClient } from './e2e/browser.ts';

const secs = Number(process.argv[2] ?? 35);
const pin = process.argv[3] ?? '15';
const extra = process.argv[4] ?? '';
const room = process.argv[5] ?? '';
const path = room ? `/s/${encodeURIComponent(room)}` : '/quickjoin';
const url = `https://anabatic.gg${path}?debug=1&net=wt&autopilot=1&seekenemy=1&pinweap=${pin}${extra}`;
const reportEvery = Number(process.env.PROBE_REPORT_EVERY ?? (process.argv.includes('--persistent') ? 60 : 0));

const c = await launchClient(url, { preload: `window.__hitvisEvents=[];window.__hitvisEventSeq=0;window.__hitvisEvent=(e)=>{const x=Object.assign({},e,{probeSeq:++window.__hitvisEventSeq});window.__hitvisEvents.push(x);if(window.__hitvisEvents.length>160)window.__hitvisEvents.shift()};` });

type ProbeResult = { lines: string[]; pilot: Record<string, unknown> | null; demos: Record<string, number>[]; demoStats: Record<string, unknown> | null; hitvisEvents: Record<string, unknown>[]; now: number };
const keep = /^(nethist90s|connected|netprobe|hitvis|  hitvis|victimhit|  victimhit|victimhit-worst|  victimhit-worst|echoes|  echoes|bind-splice|  bind-splice|shell-traj|  shell-traj|wiregap|  wiregap|parity|  parity)/;
let seenEventSeq = 0;

async function harvest(phase: string, connectedAt: number): Promise<ProbeResult> {
  const result = await c.page.evaluate(`(async () => {
    const lines = await Promise.resolve(window.__parityDump?.() ?? []);
    const pilot = window.__pilotProbe?.() ?? null;
    const demos = performance.getEntriesByType('resource')
      .filter((e) => e.name.includes('/demos/stream'))
      .slice(-6)
      .map((e) => ({ at: Math.round(e.startTime), duration: Math.round(e.duration), bytes: e.transferSize ?? -1 }));
    return { lines, pilot, demos, demoStats: window.__demoStreamStats ?? null, hitvisEvents: window.__hitvisEvents ?? [], now: performance.now() };
  })()`) as ProbeResult;
  const freshEvents = result.hitvisEvents.filter((e): boolean => Number(e.probeSeq ?? 0) > seenEventSeq);
  seenEventSeq = Math.max(seenEventSeq, ...result.hitvisEvents.map((e): number => Number(e.probeSeq ?? 0)));
  console.log('PROBE ' + JSON.stringify({ secs, pin, phase, connectedMs: Date.now() - connectedAt, perfNow: Math.round(result.now), pilot: result.pilot, demos: result.demos, demoStats: result.demoStats, hitvisEvents: freshEvents.slice(-12) }));
  for (const line of result.lines) {
    if (keep.test(line) || /ammo dry|drop\.ammo|shotRejected/i.test(line)) {console.log(line);}
  }
  return result;
}

try {
  await c.page.waitForFunction('window.__pilotProbe && window.__pilotProbe().connected', { timeout: 60000 });
  const connectedAt = Date.now();
  const endAt = connectedAt + secs * 1000;
  let result: ProbeResult | null = null;
  for (;;) {
    const remainMs = endAt - Date.now();
    if (remainMs <= 0) {break;}
    await new Promise((resolve) => setTimeout(resolve, reportEvery > 0 ? Math.min(reportEvery * 1000, remainMs) : remainMs));
    result = await harvest(Date.now() >= endAt ? 'final' : 'live', connectedAt);
    if (reportEvery <= 0) {break;}
  }
  if (!result) {result = await harvest('final', connectedAt);}
  if (!result.lines.find((line) => line.includes('hitvis:'))) {console.log('PROBE WARN no hitvis line');}
} finally {
  await closeClient(c);
}
