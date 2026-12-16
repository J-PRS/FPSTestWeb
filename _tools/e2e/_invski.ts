/** _invski.ts - ski-speed pass over the station: does the root catch a
 *  body moving at real ski speed, or does momentum defeat the pin? */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=invski&bots=0&mode=headhunt&map=rimrock&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await client.page.evaluate(`(() => {
    const nm = window.__test.networkManager;
    window.__wireEvents = [];
    for (const k of ['onInvUse', 'onInvBreak', 'onInvDone']) {
      const orig = nm[k]?.bind(nm);
      nm[k] = (...a) => { window.__wireEvents.push({ ev: k, at: performance.now() | 0 }); return orig ? orig(...a) : undefined; };
    }
    const p = window.__test.player;
    p.packItem = 'invstation'; p.pitch = -1.45;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`(window.__test.entities.deployables.items ?? []).some((i) => i.kind === 'invstation' && !i.dead && i.serverId !== undefined)`, 12000);

  for (const speed of [15, 25, 40]) {
    await client.page.evaluate(`(() => {
      const p = window.__test.player;
      const i = window.__test.entities.deployables.items.find((x) => x.kind === 'invstation' && !x.dead);
      // Place 30m east of the station on its own ground level, aim a
      // horizontal slide straight at it - a ski pass, not a walk.
      const ty = window.__test.terrain.getRenderedHeight(i.pos.x + 30, i.pos.z);
      p.pos.set(i.pos.x + 30, ty + 0.5, i.pos.z);
      p.vel.set(-${speed}, 0, 0);
      p.syncMovement?.();
      p.markTeleport?.();
      window.__evMark = window.__wireEvents.length;
    })()`);
    await sleep(2500);
    const r = JSON.parse(await client.test<string>(`JSON.stringify({
      ev: window.__wireEvents.slice(window.__evMark),
      rooted: window.__test.player.station?.rooted ?? false,
    })`));
    console.log(`${speed} m/s pass:`, JSON.stringify(r.ev), 'rooted now:', r.rooted);
  }
} finally {
  await closeClient(client);
}
