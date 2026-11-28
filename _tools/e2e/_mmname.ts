import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stack = await upStack();
const c = await launchClient(stack.clientUrl(`&room=e2emmname&bots=6&mode=dm&map=broadside&autopilot=1`));
try {
  await c.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(14000);
  const out = await c.page.evaluate(`(() => {
    const t = window.__test;
    const rows = [];
    t.scene.traverse((o) => {
      if (!o.isMesh || !Array.isArray(o.material)) return;
      const names = [];
      let p = o;
      while (p && names.length < 7) { if (p.name) names.push(p.name); p = p.parent; }
      // nearest player distance
      let best = 1e9;
      if (t.entities) {
        for (const e of Object.values(t.entities)) {
          const ep = e && (e.pos ?? e.position);
          if (!ep) continue;
          const wp = new o.position.constructor();
          o.getWorldPosition(wp);
          const d = Math.hypot(wp.x - ep.x, wp.y - ep.y, wp.z - ep.z);
          if (d < best) best = Math.round(d * 10) / 10;
        }
      }
      rows.push({ mesh: o.name || '(anon)', chain: names.join('<'), slots: o.material.length, nearPlayer: best });
    });
    return rows.slice(0, 6);
  })()`);
  console.log('MMNAME', JSON.stringify(out, null, 1).slice(0, 2400));
} finally {
  await closeClient(c);
  await stack.down();
}
process.exit(0);
