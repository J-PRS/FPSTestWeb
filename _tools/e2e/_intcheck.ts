import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stack = await upStack();
const c = await launchClient(stack.clientUrl(`&room=e2eint&bots=2&mode=dm&map=broadside&autopilot=0`));
try {
  await c.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(9000);
  const out = await c.page.evaluate(`(() => {
    const t = window.__test;
    let castR = 0, castRTris = 0, kit = 0;
    t.scene.traverse((o) => {
      if (!o.isMesh) return;
      if (o.userData && o.userData.castR !== undefined) {
        castR += 1;
        const idx = o.geometry.index, pos = o.geometry.attributes.position;
        castRTris += Math.round((idx ? idx.count : pos.count) / 3);
      }
      if (o.userData && o.userData.kitPiece) kit += 1;
    });
    return { interiorMeshes: castR, interiorTris: castRTris, kitPieces: kit };
  })()`);
  console.log('INTCHECK', JSON.stringify(out));
} finally {
  await closeClient(c);
  await stack.down();
}
process.exit(0);
