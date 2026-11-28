import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stack = await upStack();
const c = await launchClient(stack.clientUrl(`&room=e2ehull&bots=10&mode=dm&map=broadside&autopilot=1`));
try {
  await c.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(20000);
  const out = await c.page.evaluate(`(() => {
    const t = window.__test;
    let castR = 0, castRTris = 0, multi = 0, total = 0;
    t.scene.traverse((o) => {
      if (!o.isMesh) return;
      total += 1;
      if (Array.isArray(o.material)) multi += 1;
      if (o.userData && o.userData.castR !== undefined) {
        castR += 1;
        const idx = o.geometry.index, pos = o.geometry.attributes.position;
        castRTris += Math.round((idx ? idx.count : pos.count) / 3);
      }
    });
    // aim camera at the hull cluster
    const cam = t.camera ?? (t.rendererSetup && t.rendererSetup.camera);
    if (cam) {
      cam.position.set(-40, 80, 90);
      cam.lookAt(-21, 65, 112);
    }
    return { castR, castRTris, multi, total };
  })()`);
  console.log('HULLCHECK', JSON.stringify(out));
  await sleep(1500);
  await c.page.screenshot({ path: '_scratch/hullcheck.png' });
  console.log('SHOT-SAVED');
} finally {
  await closeClient(c);
  await stack.down();
}
process.exit(0);
