/**
 * _cloakxray.ts - reproduce the own-body TP cloak xray in Z-cam:
 * join, third person, cloak on, screenshot from several orbit angles.
 *
 *   E2E_GPU=1 bun _tools/e2e/_cloakxray.ts
 */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://localhost:5402/?mode=headhunt&map=rimrock&bots=0';
const client = await launchClient(url);

try {
  await client.waitFor(`t.player && t.player.model && t.player.model.object3D`, 40000);
  await sleep(1500); // spawn + GLB load
  console.log('connected.');
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.thirdPerson = true;
    p.status.setCloaked(true);
    // freeze in place for a clean shot
    p.vel.set(0, 0, 0);
  })()`);
  await sleep(1500); // ghost fade + shell build settle
  await client.page.screenshot({ path: '_scratch/cloakxray-back.png' });
  console.log('shot 1: default z-cam (back)');

  // inspect what the shell/twin coverage actually looks like
  const info = await client.test<string>(`(() => {
    const p = window.__test.player;
    const shell = p.status.cloakShell;
    if (!shell) { return JSON.stringify({ shell: false }); }
    // clones/twins ride the SOURCE meshes inside the model hierarchy, so
    // count everything under the model root in one pass.
    let clones = 0, twins = 0, skinnedTwins = 0, bodyMeshes = 0, skinnedBody = 0;
    const names = [];
    p.model.object3D.traverse((o) => {
      if (o.userData.fxShell) { clones += 1; return; }
      if (o.userData.depthTwin) { twins += 1; if (o.isSkinnedMesh) { skinnedTwins += 1; } return; }
      if ((o.isMesh || o.isSkinnedMesh) && !o.userData.iffHull) {
        bodyMeshes += 1; if (o.isSkinnedMesh) { skinnedBody += 1; }
        names.push(o.name + (o.isSkinnedMesh ? '[skinned]' : ''));
      }
    });
    return JSON.stringify({ shell: true, clones, twins, skinnedTwins, bodyMeshes, skinnedBody, names, visible: shell.mesh.visible });
  })()`);
  console.log('coverage:', info);

  // orbit the camera around the body for more angles
  for (const [name, yawOff] of [['front', Math.PI], ['side', Math.PI / 2]] as const) {
    await client.page.evaluate(`(() => {
      const p = window.__test.player;
      p.yaw += ${yawOff};
    })()`);
    await sleep(400);
    await client.page.screenshot({ path: `_scratch/cloakxray-${name}.png` });
    console.log(`shot: ${name}`);
  }
} finally {
  await closeClient(client);
}
console.log('done');
process.exit(0);
