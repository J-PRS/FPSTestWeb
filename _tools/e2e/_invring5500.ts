/** _invring5500.ts - probe the SHIPPING preview build: does #inv-ring
 *  exist in the DOM, and does it animate when the channel freeze runs?
 *  E2E_GPU=1 bun _tools/e2e/_invring5500.ts */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=invring5500&bots=0&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(1000);
  const dom = await client.test<string>(`JSON.stringify({
    exists: !!document.getElementById('inv-ring'),
    hudHtml: document.getElementById('inv-ring')?.outerHTML ?? 'MISSING',
    hasFrac: typeof window.__test.player.stationChannelFrac,
    bundleHasRing: document.querySelector('#hud')?.innerHTML.includes('inv-ring') ?? false })`);
  console.log('DOM probe:', dom);
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.stationFreeze({ x: p.pos.x, y: p.pos.y, z: p.pos.z }, 5);
  })()`);
  await sleep(1000);
  const mid = await client.test<string>(`JSON.stringify({
    frac: Math.round(window.__test.player.stationChannelFrac * 100) / 100,
    rooted: window.__test.player.stationRooted,
    w: document.getElementById('inv-ring')?.style.width ?? 'n/a',
    op: document.getElementById('inv-ring')?.style.opacity ?? 'n/a',
    cs: (() => { const r = document.getElementById('inv-ring'); if (!r) {return 'no el';} const c = getComputedStyle(r); return c.borderWidth + ' ' + c.borderColor + ' z' + c.zIndex + ' op' + c.opacity; })() })`);
  console.log('mid-channel:', mid);
  await client.page.screenshot({ path: '_scratch/invring-5500.png' });
} finally { await closeClient(client); }
