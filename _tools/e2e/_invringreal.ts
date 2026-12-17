/** _invringreal.ts - REAL wire path: throw invstation, walk in, screenshot
 *  the ring mid-channel. E2E_GPU=1 bun _tools/e2e/_invringreal.ts */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://localhost:5400/?debug&room=invringreal&bots=0&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.page.mouse.click(400, 300);
  await sleep(400);
  // Throw the station right at our feet, wait for it to seat.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation'; p.beltCharges = 10; p.pitch = -0.9;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).filter((i) => i.kind === 'invstation' && !i.dead).length === 1`, 15000);
  console.log('station seated');
  // Read server channel duration + watch for the root, then screenshot fast.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    // stand basically on the plate: walk onto it via input
    p.pos.y += 0.1;
    window.__rootWatch = setInterval(() => {
      if (p.stationRooted && !window.__shot) {
        window.__shot = true;
        document.title = 'ROOTED';
      }
    }, 30);
  })()`);
  // Drive forward input for a couple seconds to step onto the plate.
  await client.page.keyboard.down('KeyW');
  await client.page.waitForFunction(`document.title === 'ROOTED'`, { timeout: 12000 }).catch(() => null);
  await client.page.keyboard.up('KeyW');
  const rootedNow = await client.test<boolean>(`window.__test.player.stationRooted`);
  console.log('rooted:', rootedNow);
  if (rootedNow) {
    await client.page.screenshot({ path: '_scratch/invring-real.png' });
    const st = await client.test<string>(`JSON.stringify({
      frac: window.__test.player.stationChannelFrac,
      w: document.getElementById('inv-ring')?.style.width,
      op: document.getElementById('inv-ring')?.style.opacity,
      disp: getComputedStyle(document.getElementById('inv-ring')).display,
      vis: getComputedStyle(document.getElementById('inv-ring')).visibility })`);
    console.log('ring mid-channel:', st);
  } else {
    console.log('never rooted - probe inconclusive');
  }
} finally { await closeClient(client); }
