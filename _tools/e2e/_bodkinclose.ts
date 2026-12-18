import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5400/?offline&bots=0&mode=dm&map=rimrock';
const client = await launchClient(url);
try {
  await client.waitFor(`t.player && t.player.pos`, 30000);
  await sleep(4000);
  const r = await client.page.evaluate(`(async () => {
    const t = window.__test;
    const scene = t.scene ?? t.world?.scene ?? null;
    if (!scene) { return 'no scene on __test: ' + Object.keys(t).join(','); }
    const pv = await import('/src/effects/projectileVisuals.ts');
    const out = [];
    for (let i = 0; i < 4; i += 1) {
      const mesh = pv.shellMesh({ meshType: 'arrow', bodyRadius: 0.15, meshColor: 0x99a0a8, litMesh: true });
      const yawA = p.yaw + (i - 1.5) * 0.28; // fan across the view
      const fx = Math.sin(yawA), fz = Math.cos(yawA);
      mesh.position.set(p.pos.x + fx * 2.0, p.pos.y + 1.62, p.pos.z + fz * 2.0);
      mesh.rotation.y = yawA + Math.PI / 2 + i * 0.35; // progressive cross angles
      mesh.scale.setScalar(2.5);
      scene.add(mesh);
      out.push(i);
    }
    return 'parked';
  })()`);
  console.log(r);
  await sleep(700);
  await client.page.screenshot({ path: '_scratch/bodkin_close.png' });
  console.log('close written');
} finally {
  await closeClient(client);
}
