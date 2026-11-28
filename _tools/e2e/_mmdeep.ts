import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stack = await upStack();
const c = await launchClient(stack.clientUrl(`&room=e2emmd&bots=6&mode=dm&map=broadside&autopilot=1`));
try {
  await c.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(16000);
  const out = await c.page.evaluate(`(() => {
    const t = window.__test;
    const rows = [];
    t.scene.traverse((o) => {
      if (!o.isMesh || !Array.isArray(o.material)) return;
      rows.push({
        indexed: !!o.geometry.index,
        groups: (o.geometry.groups || []).length,
        slots: o.material.length,
        attrs: Object.keys(o.geometry.attributes).join(','),
        matTypes: o.material.map((m) => m.type.slice(4, 10)).join('|'),
        sigs: new Set(o.material.map((m) => (m.color ? m.color.getHexString() : '?'))).size,
        colors: [...new Set(o.material.map((m) => (m.color ? m.color.getHexString() : '?')))].join(','),
      });
    });
    let castR = 0, castRTris = 0;
    t.scene.traverse((o) => {
      if (!o.isMesh) return;
      if (o.userData && o.userData.castR !== undefined) {
        castR += 1;
        const ix = o.geometry.index, ps = o.geometry.attributes.position;
        castRTris += Math.round((ix ? ix.count : ps.count) / 3);
      }
    });
    return { rows: rows.slice(0, 4), castR, castRTris };
  })()`);
  console.log('MMDEEP', JSON.stringify(out));
} finally {
  await closeClient(c);
  await stack.down();
}
process.exit(0);
