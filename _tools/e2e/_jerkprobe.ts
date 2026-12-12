import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
await new Promise((r): void => { setTimeout(r, 75_000); });
const dump = await c.page.evaluate((): unknown => {
  const td = (window as unknown as { __trailDump?: () => Record<string, unknown> }).__trailDump?.() ?? {};
  return { jerks: td['jerks'], jerksWire: td['jerksWire'], jerksAir: td['jerksAir'], jerksAirWire: td['jerksAirWire'], frames: td['frames'], worstJerkDeg: td['worstJerkDeg'], offPeak: td['offPeak'], kf: td['kf'], birthLeadMs: td['birthLeadMs'], watchdogKills: td['watchdogKills'], airByWt: td['airByWt'], jerksSim: td['jerksSim'], jerksSimAir: td['jerksSimAir'], simByWt: td['simByWt'], jerkAges: td['jerkAges'] };
});
console.log('JERKPROBE ' + JSON.stringify(dump));
await closeClient(c);
process.exit(0);
