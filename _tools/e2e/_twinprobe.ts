// Verification: source-level shell fix (depthWrite+FrontSide) in z-cam.
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://localhost:5402/?mode=headhunt&map=rimrock&bots=0');
try {
  await client.waitFor(`t.player && t.player.model && t.player.model.object3D`, 40000);
  await sleep(1500);
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.thirdPerson = true;
    p.status.setCloaked(true);
    p.vel.set(0, 0, 0);
  })()`);
  await sleep(1200);
  await client.page.screenshot({ path: '_scratch/cloak-verify-back.png' });
  // moving pose - ski/jet anim bends the body into more crevices
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.yaw += 2.2;
  })()`);
  await sleep(400);
  await client.page.screenshot({ path: '_scratch/cloak-verify-angle.png' });
  const m = await client.test<string>(`(() => {
    let sh = null;
    window.__test.player.model.object3D.traverse((o) => {
      if (!sh && o.userData.fxShell && o.material && o.material.isShaderMaterial) { sh = o.material; }
    });
    return JSON.stringify({ depthWrite: sh.depthWrite, side: sh.side });
  })()`);
  console.log('live material:', m);
} finally { await closeClient(client); }
process.exit(0);
