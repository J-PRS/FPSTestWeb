/** _drawcensus.ts - what composes the combat-frame draw calls. Walks the
 *  live scene counting visible renderables by class+name; renderer.info
 *  gives the ground-truth call/triangle count for the same frame. */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stack = await upStack();
const c = await launchClient(stack.clientUrl(`&room=e2ecensus&bots=10&mode=dm&map=broadside&autopilot=1`));

try {
  await c.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await c.waitFor(`window.__botpilot`, 20000).catch(() => {});
  await sleep(20000); // combat underway

  const out = await c.page.evaluate(`(() => {
    const t = window.__test;
    const buckets = new Map();
    let totalAll = 0;
    t.scene.traverse((o) => {
      if (!o.isMesh && !o.isPoints && !o.isLine && !o.isSprite) return;
      if (!o.visible) return;
      // invisible-by-ancestor cull: three skips the whole subtree
      let anc = o.parent, hidden = false;
      while (anc) { if (!anc.visible) { hidden = true; break; } anc = anc.parent; }
      if (hidden) return;
      totalAll += 1;
      const chain = [];
      let p = o;
      while (p && chain.length < 4) { if (p.name) chain.push(p.name); p = p.parent; }
      const matArr = Array.isArray(o.material) ? o.material : [o.material];
      const matKey = matArr.map((mm) => mm ? (mm.type + '/' + (mm.map ? 'tex' : 'flat') + '/' + (mm.transparent ? 't' : 'o')) : '?').join('+');
      const key = (o.isInstancedMesh ? 'instanced ' : '') + (chain[0] || '(anon)') + ' < ' + (chain[1] ?? '') + ' :: ' + o.type + ' :: ' + matKey + ' :: geo' + (o.geometry ? o.geometry.uuid.slice(0, 6) : '?');
      const cur = buckets.get(key) ?? { n: 0, tris: 0 };
      cur.n += 1;
      const idx = o.geometry && o.geometry.index;
      const pos = o.geometry && o.geometry.attributes && o.geometry.attributes.position;
      cur.tris += Math.round(((idx ? idx.count : pos ? pos.count : 0) / 3) * (o.count ?? 1));
      buckets.set(key, cur);
    });
    const rows = [...buckets.entries()].sort((a, b) => b[1].n - a[1].n);
    const r = t.rendererSetup.renderer;
    return { totalAll, rows: rows.slice(0, 25), info: { calls: r.info.render.calls, tris: r.info.render.triangles } };
  })()`);
  console.log('renderer.info: calls=', out.info.calls, 'tris=', out.info.tris);
  console.log('visible renderables:', out.totalAll);
  for (const [k, v] of out.rows) console.log(String(v.n).padStart(5), 'tris=' + String(v.tris).padStart(8), k);
} finally { await closeClient(c); await stack.down(); }
