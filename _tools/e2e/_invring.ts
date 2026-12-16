/** _invring.ts - station channel ring visual proof: force a long freeze,
 *  screenshot at ~80% and ~30% remaining - the ring must shrink at
 *  constant stroke/opacity. E2E_GPU=1 bun _tools/e2e/_invring.ts */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://localhost:5400/?debug&room=invring1&bots=0&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(1500);
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    window.__chanTest = () => p.stationFreeze({ x: p.pos.x, y: p.pos.y, z: p.pos.z }, 8);
  })()`);
  // Start the channel and shoot at ~80% remaining.
  await client.page.evaluate(`window.__chanTest()`);
  await sleep(1600);
  await client.page.screenshot({ path: '_scratch/invring-80.png' });
  await sleep(4000); // ~30% remaining
  await client.page.screenshot({ path: '_scratch/invring-30.png' });
  const probe = await client.test<string>(`JSON.stringify({
    frac: window.__test.player.stationChannelFrac,
    rooted: window.__test.player.stationRooted,
    w: document.getElementById('inv-ring')?.style.width,
    op: document.getElementById('inv-ring')?.style.opacity })`);
  console.log('ring state @30%:', probe);
  await sleep(2500); // channel over - ring must be gone
  const end = await client.test<string>(`JSON.stringify({
    frac: window.__test.player.stationChannelFrac,
    w: document.getElementById('inv-ring')?.style.width,
    op: document.getElementById('inv-ring')?.style.opacity })`);
  console.log('ring state after end:', end);
} finally { await closeClient(client); }
