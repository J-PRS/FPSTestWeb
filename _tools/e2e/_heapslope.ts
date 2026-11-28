/** heapslope.ts - usedJSHeapSize time series on a live autopilot session.
 *  Linear growth = leak; sawtooth around a flat mean = healthy GC. */
import { launchClient, closeClient } from './browser.ts';
const SECS = Number(process.argv[2] ?? 240);
const SERVER = process.env.PILOT_SERVER ?? 'play.jprice.app';
const url = `http://localhost:5400/?server=${SERVER}&room=heapslope&map=broadside&mode=ctf&autopilot=1`;
const c = await launchClient(url);
try {
  await c.waitFor(`window.__botpilot`, 20000);
  // Warm past the room-fill transient: botFill populations grow for the
  // first minute+, and entity-count growth reads exactly like a leak.
  await new Promise((r): void => { setTimeout(r, 90000); });
  console.log('t,s,heapMB,note');
  const t0 = Date.now();
  for (let t = 0; t < SECS; t += 10) {
    await new Promise((r): void => { setTimeout(r, 10000); });
    const mb = await c.page.evaluate(`(performance.memory ? performance.memory.usedJSHeapSize / 1048576 : -1).toFixed(1)`);
    console.log(`${((Date.now() - t0) / 1000).toFixed(0)},${mb}`);
  }
} finally { await closeClient(c); }
