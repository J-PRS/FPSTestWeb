/** _invreclaim.ts - THE decisive experiment: does the deploy claim survive
 *  a server-restart seat handoff? Throw #1 pre-restart (control), restart,
 *  throw #2 post-reclaim. Claim log on the server is the truth. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=bootstall&mode=headhunt&map=rimrock&bots=0');
const throwStation = async (tag: string): Promise<void> => {
  const r = await client.test<string>(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation'; p.beltCharges = 10; p.vel.set(0, 0, 0); p.pitch = -1.2; p.throwLockT = 0;
    window.__test.entities.deployables.deploy();
    return JSON.stringify({ connected: window.__test.networkManager.isConnected() });
  })()`);
  console.log(`${tag}: thrown`, r);
};
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await sleep(2000);
  await throwStation('pre-restart');
  await sleep(3000);
  // Restart the server out from under the session - the seat handoff.
  await fetch('http://127.0.0.1:8000/dev/shutdown').catch(() => undefined);
  console.log('server restarting - waiting for reclaim...');
  await sleep(10000);
  const conn = await client.test<string>(`JSON.stringify({ connected: window.__test.networkManager.isConnected() })`);
  console.log('post-restart connection:', conn);
  await sleep(4000);
  await throwStation('post-reclaim');
  await sleep(4000);
  await closeClient(client);
} finally {
  try { await closeClient(client); } catch { /* already closed */ }
}
