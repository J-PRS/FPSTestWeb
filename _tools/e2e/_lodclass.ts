/**
 * _lodclass.ts - classify seamScan jumps: same-level boundaries (must be
 * ~zero - detector noise floor) vs cross-level (morph-band cracks), and
 * crack distance from eye (the band-dependence test).
 */
import { upStack } from './env.ts';
import { launchClient, closeClient } from './browser.ts';

const extra = process.argv[2] ?? '';
const tag = process.argv[3] ?? 'base';
const stack = await upStack();
try {
  const c = await launchClient(stack.clientUrl(`&room=lodclass&map=lagoon&bots=2&net=ws${extra}`));
  await c.waitFor('window.__test && window.__test.networkManager && window.__test.networkManager.isConnected()', 90000);
  await c.waitFor('window.__test.terrain && isFinite(window.__test.terrain.getHeight(0,0))', 60000);
  await c.waitFor('typeof window.__cdlodSeams === "function"', 30000);
  await new Promise((r) => setTimeout(r, 5000));
  await c.page.evaluate(`(() => { const p = window.__test.player;
    const h = window.__test.terrain.getHeight(0, 0);
    p.pos.set(0, h + 1.7, 0); p.vel.set(0,0,0);
    p.syncMovement && p.syncMovement(); p.markTeleport && p.markTeleport(); })()`);
  await new Promise((r) => setTimeout(r, 2000));
  const out = await c.page.evaluate(`(() => {
    const T = window.__test.terrain;
    const cd = T.cdlod ?? window.__test.cdlod;
    const nodes = cd.surfaceNodes;
    const eye = window.__test.player.pos;
    const lvlOf = (n) => { let L = 0; for (const s of [5,10,20,40,80]) { if (Math.abs(n.spacing - s) < 0.01) { return L; } L += 1; } return -1; };
    const rows = [];
    const EPS = 0.05, STEP = 4;
    for (const node of nodes) {
      const half = node.halfSize;
      const L = lvlOf(node);
      for (let side = 0; side < 4; side += 1) {
        const vertical = side < 2;
        const sign = side % 2 === 0 ? -1 : 1;
        const nx = vertical ? sign : 0, nz = vertical ? 0 : sign;
        let worst = 0, worstD = 0, worstT = 0, sum = 0, n = 0, over1 = 0;
        for (let t = -half; t <= half; t += STEP) {
          const ex = node.originX + (vertical ? sign * half : t);
          const ez = node.originZ + (vertical ? t : sign * half);
          const hIn = T.getRenderedHeight(ex - nx * EPS, ez - nz * EPS);
          const hOut = T.getRenderedHeight(ex + nx * EPS, ez + nz * EPS);
          const jump = Math.abs(hIn - hOut);
          sum += jump; n += 1;
          if (jump > 1) { over1 += 1; }
          if (jump > worst) { worst = jump; worstT = t; worstD = Math.hypot(ex - eye.x, ez - eye.z); }
        }
        // what level is outside this edge, at the midpoint?
        const mx = node.originX + (vertical ? sign * (half + 1) : 0);
        const mz = node.originZ + (vertical ? 0 : sign * (half + 1));
        let outL = -9;
        for (const m of nodes) {
          if (m === node) { continue; }
          if (Math.abs(mx - m.originX) < m.halfSize && Math.abs(mz - m.originZ) < m.halfSize) { outL = lvlOf(m); break; }
        }
        rows.push({ L, outL, side, worst: +worst.toFixed(2), worstD: Math.round(worstD), mean: +(sum / n).toFixed(3), over1 });
      }
    }
    // aggregate: same-level vs cross-level
    const agg = {};
    for (const r of rows) {
      const k = r.outL === -9 ? 'no-neighbour' : (r.outL === r.L ? 'same-level' : 'cross-level(' + r.L + '->' + r.outL + ')');
      const a = agg[k] ??= { sides: 0, worst: 0, over1: 0, worstD: 0, sumMean: 0 };
      a.sides += 1; a.worst = Math.max(a.worst, r.worst); a.over1 += r.over1; a.sumMean += r.mean;
      if (r.worst >= a.worst) { a.worstD = r.worstD; }
    }
    return JSON.stringify(agg);
  })()`);
  const agg = JSON.parse(out);
  for (const [k, a] of Object.entries(agg)) {
    console.log(`[${tag}] ${k}: sides=${a.sides} worst=${a.worst}m @~${a.worstD}m-from-eye over1m-count=${a.over1} mean=${(a.sumMean / a.sides).toFixed(3)}m`);
  }
  await closeClient(c);
} finally { await stack.down(); }
