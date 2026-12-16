/** _invringe2e.ts - REAL wire path on the shipping build: throw station,
 *  warp onto it, server roots us, ring must paint. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=invringe2e&bots=0&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.page.mouse.click(400, 300);
  await sleep(400);
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation'; p.beltCharges = 10; p.pitch = -0.9;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).filter((i) => i.kind === 'invstation' && !i.dead).length === 1`, 15000);
  // Warp onto the plate with movement sync, then stand still.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    const st = window.__test.entities.deployables.items.find((i) => i.kind === 'invstation' && !i.dead);
    const pos = st.group?.position ?? st.pos;
    p.pos.set(pos.x, pos.y + 0.1, pos.z);
    p.vel.set(0, 0, 0);
    if (p.movement?.getState) {const s = p.movement.getState(); if (s.pos) {s.pos.copy ? s.pos.copy(p.pos) : s.pos.set(p.pos.x, p.pos.y, p.pos.z);}}
  })()`);
  // Watch for the root over a few seconds (throttled rAF tolerant).
  const rooted = await client.waitFor(`window.__test.player.stationRooted === true`, 12000).then(() => true).catch(() => false);
  console.log('rooted via real wire:', rooted);
  if (rooted) {
    await sleep(600); // let a few frames paint
    const st = await client.test<string>(`JSON.stringify({
      frac: Math.round(window.__test.player.stationChannelFrac * 100) / 100,
      w: document.getElementById('inv-ring')?.style.width ?? 'EMPTY',
      op: document.getElementById('inv-ring')?.style.opacity ?? 'EMPTY' })`);
    console.log('ring state mid real channel:', st);
    await client.page.screenshot({ path: '_scratch/invring-e2e.png' });
  }
} finally { await closeClient(client); }
