/**
 * _lodfullweld.ts - the decisive weld test. At eye distances beyond the
 * morph end the fine edge is fully welded onto the parent chord, so the
 * crack there must be EXACTLY zero. Nonzero = weld logic broken even at
 * full morph; zero = cracks are the partial-band design exposure.
 */
import { upStack } from './env.ts';
import { launchClient, closeClient } from './browser.ts';

const extra = process.argv[2] ?? '';
const tag = process.argv[3] ?? 'base';
const stack = await upStack();
try {
  const c = await launchClient(stack.clientUrl(`&room=lodfw&map=lagoon&bots=2&net=ws${extra}`));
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
    const cd = T.cdlod;
    const nodes = cd.surfaceNodes;
    const eye = window.__test.player.pos;
    const EPS = 0.05, STEP = 2;
    // For every cross-level boundary point: measure jump AND the vertex's
    // morph state (eyeDist vs morphRange). Bucket: inside-band / past-end.
    const buckets = { pastEnd: { n: 0, max: 0, sum: 0, over01: 0 }, inBand: { n: 0, max: 0, sum: 0, over01: 0 }, beforeStart: { n: 0, max: 0, sum: 0, over01: 0 } };
    const lvlOf = (n) => { const sp = [5,10,20,40,80]; for (let L = 0; L < sp.length; L += 1) { if (Math.abs(n.spacing - sp[L]) < 0.01) { return L; } } return -1; };
    for (const node of nodes) {
      const half = node.halfSize;
      const L = lvlOf(node);
      const mr = node.morphRange;
      if (!mr) { continue; }
      for (let side = 0; side < 4; side += 1) {
        const vertical = side < 2;
        const sign = side % 2 === 0 ? -1 : 1;
        const nx = vertical ? sign : 0, nz = vertical ? 0 : sign;
        // only sides that weld (coarser neighbour) matter
        const weldMask = node.morphSides ? node.morphSides[side] : 1;
        for (let t = -half; t <= half; t += STEP) {
          const ex = node.originX + (vertical ? sign * half : t);
          const ez = node.originZ + (vertical ? t : sign * half);
          const hIn = T.getRenderedHeight(ex - nx * EPS, ez - nz * EPS);
          const hOut = T.getRenderedHeight(ex + nx * EPS, ez + nz * EPS);
          const jump = Math.abs(hIn - hOut);
          if (jump < 0.01) { continue; }
          const d = Math.hypot(ex - eye.x, ez - eye.z);
          const b = d >= mr[1] ? buckets.pastEnd : (d >= mr[0] ? buckets.inBand : buckets.beforeStart);
          b.n += 1; b.sum += jump; b.max = Math.max(b.max, jump);
          if (jump > 0.1) { b.over01 += 1; }
          if (weldMask === 0 && jump > 0.5 && b === buckets.pastEnd) {
            b.unwelded = (b.unwelded ?? 0) + 1;
          }
        }
      }
    }
    const fmt = (b) => b.n === 0 ? 'none' : ('n=' + b.n + ' max=' + b.max.toFixed(2) + 'm mean=' + (b.sum/b.n).toFixed(3) + 'm over0.1m=' + b.over01 + (b.unwelded ? ' UNWELDED-SIDE=' + b.unwelded : ''));
    return JSON.stringify({
      pastMorphEnd: fmt(buckets.pastEnd),
      insideBand: fmt(buckets.inBand),
      beforeMorphStart: fmt(buckets.beforeStart),
    });
  })()`);
  const r = JSON.parse(out);
  console.log('[' + tag + '] past-morph-end (must be zero): ' + r.pastMorphEnd);
  console.log('[' + tag + '] inside-morph-band:            ' + r.insideBand);
  console.log('[' + tag + '] before-morph-start:           ' + r.beforeMorphStart);
  await closeClient(c);
} finally { await stack.down(); }
