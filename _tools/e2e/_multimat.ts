/** _multimat.ts - identify the multi-material meshes: what they are,
 *  how many groups, how many DISTINCT materials the slots really hold. */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stack = await upStack();
const c = await launchClient(stack.clientUrl(`&room=e2emm&bots=6&mode=dm&map=broadside&autopilot=1`));

try {
  await c.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(12000);

  const out = await c.page.evaluate(`(() => {
    const t = window.__test;
    const rows = [];
    t.scene.traverse((o) => {
      if (!o.isMesh || !Array.isArray(o.material)) return;
      let anc = o.parent, hidden = false;
      while (anc) { if (!anc.visible) { hidden = true; break; } anc = anc.parent; }
      if (hidden || !o.visible) return;
      const chain = [];
      let p = o.parent;
      while (p && chain.length < 5) { chain.push(p.type + (p.name ? ':' + p.name : '')); p = p.parent; }
      const sigs = new Map();
      for (const m of o.material) {
        const sig = m.type + '/' + (m.color ? m.color.getHexString() : '?') + '/' + (m.map ? 'tex' : 'flat');
        sigs.set(sig, (sigs.get(sig) ?? 0) + 1);
      }
      const wp = new (o.position.constructor)();
      o.getWorldPosition(wp);
      rows.push({
        pos: [Math.round(wp.x), Math.round(wp.y), Math.round(wp.z)].join(','),
        slots: o.material.length,
        distinctSigs: sigs.size,
        groups: (o.geometry.groups || []).length,
        sigs: [...sigs.keys()].join(' | '),
        chain: chain.join(' < '),
        skinned: !!o.isSkinnedMesh,
        geoTri: Math.round((o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3),
      });
    });
    return rows;
  })()`);
  console.log(JSON.stringify(out, null, 1).slice(0, 5000));
} finally {
  await closeClient(c);
  await stack.down();
}
process.exit(0);
