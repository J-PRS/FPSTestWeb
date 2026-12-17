/** _invrotate.ts - does the deploy claim survive WT session rotation?
 *  Probes are all <60s and never rotate; real sessions rotate at ~100s.
 *  Throw #1 fresh (control), wait past rotation, throw #2. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=bootstall&mode=headhunt&map=rimrock&bots=0');
const throwStation = async (tag: string): Promise<void> => {
  await client.test<string>(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation'; p.beltCharges = 10; p.vel.set(0, 0, 0); p.pitch = -1.2; p.throwLockT = 0;
    window.__test.entities.deployables.deploy();
    return 'ok';
  })()`);
  console.log(`${tag}: thrown at`, new Date().toISOString().slice(11, 19));
};
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await sleep(2000);
  await throwStation('fresh');
  console.log('waiting 150s - across the rotation window...');
  for (let i = 0; i < 15; i += 1) {
    await sleep(10000);
    if (i % 3 === 0) {console.log('t+', (i + 1) * 10, 's');}
  }
  await throwStation('post-rotation');
  await sleep(4000);
  await closeClient(client);
} finally {
  try { await closeClient(client); } catch { /* closed */ }
}
