import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
await new Promise((r): void => { setTimeout(r, 75_000); });
const d = await c.page.evaluate((): unknown => {
  const t = (window as unknown as { __test?: { world?: { netPickups?: Map<number, { nugget?: { settled?: boolean; collected?: boolean; pos: { x: number; y: number; z: number }; vel?: { x: number; y: number; z: number } } }>; netPickupsParked?: Map<number, unknown> } } }).__test;
  const pm = t?.world?.netPickups;
  if (!pm) {return { err: 'no netPickups', hasTest: !!t, hasWorld: !!t?.world };}
  const rows: unknown[] = [];
  let unsettledZeroVel = 0; let unsettledMoving = 0; let settledN = 0;
  for (const [id, e] of pm.entries()) {
    const n = e.nugget;
    if (!n) {continue;}
    const vzero = n.vel ? (n.vel.x === 0 && n.vel.y === 0 && n.vel.z === 0) : 'n/a';
    if (n.settled) {settledN += 1;}
    else if (vzero === true) {unsettledZeroVel += 1;}
    else {unsettledMoving += 1;}
    rows.push({ id, st: n.settled, col: n.collected, vz: vzero });
  }
  return { total: pm.size, settledN, unsettledZeroVel, unsettledMoving, parked: t.world.netPickupsParked?.size ?? -1, sample: rows.slice(0, 30) };
});
console.log('PICKSTATE ' + JSON.stringify(d));
await closeClient(c);
process.exit(0);
