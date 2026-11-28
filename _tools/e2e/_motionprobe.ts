/** _motionprobe.ts - do the multi-material meshes move? Tracks world
 *  positions of the same meshes across 4s: moving = player-attached,
 *  static = world prop. Also records skinned parent chain + mesh scale. */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stack = await upStack();
const c = await launchClient(stack.clientUrl(`&room=e2emotion&bots=6&mode=dm&map=broadside&autopilot=1`));
try {
  await c.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(14000);
  const snap = `(() => {
    const t = window.__test;
    const rows = [];
    t.scene.traverse((o) => {
      if (!o.isMesh || !Array.isArray(o.material)) return;
      let anc = o.parent, hidden = false;
      while (anc) { if (!anc.visible) { hidden = true; break; } anc = anc.parent; }
      if (hidden || !o.visible) return;
      const wp = new o.position.constructor();
      o.getWorldPosition(wp);
      // skinned ancestor? player models hang under skinned rigs
      let p = o.parent, skinnedAnc = false, chainTypes = [];
      while (p && chainTypes.length < 6) {
        chainTypes.push(p.type);
        if (p.isSkinnedMesh || p.type === 'Bone') skinnedAnc = true;
        p = p.parent;
      }
      rows.push({ id: o.geometry.uuid.slice(0, 8), x: Math.round(wp.x * 10) / 10, y: Math.round(wp.y * 10) / 10, z: Math.round(wp.z * 10) / 10, slots: o.material.length, skinnedAnc, chain: chainTypes.join('<') });
    });
    return rows;
  })()`;
  const a = await c.page.evaluate(snap);
  await sleep(4000);
  const b = await c.page.evaluate(snap);
  const out = [];
  for (const ra of a) {
    const rb = b.find((r) => r.id === ra.id && r.slots === ra.slots);
    if (!rb) { out.push({ ...ra, moved: 'gone' }); continue; }
    const d = Math.hypot(rb.x - ra.x, rb.y - ra.y, rb.z - ra.z);
    out.push({ id: ra.id, slots: ra.slots, moved4s: Math.round(d * 100) / 100, skinnedAnc: ra.skinnedAnc, chain: ra.chain.slice(0, 60) });
  }
  console.log('MOTION', JSON.stringify(out.slice(0, 8)));
} finally {
  await closeClient(c);
  await stack.down();
}
process.exit(0);
