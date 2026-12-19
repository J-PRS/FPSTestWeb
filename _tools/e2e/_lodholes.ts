/**
 * _lodholes.ts - numeric terrain LOD seam audit. Uses the in-game
 * window.__cdlodSeams() (CPU mirror of the actually-drawn surface) at a
 * sweep of eye positions. No screenshots, no eyeballs - crack widths in
 * meters. Morph state is camera-dependent, so each spot teleports then
 * scans. Extra query args allow skirt/ring A/B: &cdlodskirt=4 etc.
 *   E2E_GPU=1 bun _tools/e2e/_lodholes.ts [extraQuery] [tag]
 */
import { upStack } from './env.ts';
import { launchClient, closeClient } from './browser.ts';

const extra = process.argv[2] ?? '';
const tag = process.argv[3] ?? 'base';
const stack = await upStack();
try {
  const c = await launchClient(stack.clientUrl(`&room=lodprobe&map=lagoon&bots=2&net=ws${extra}`));
  await c.waitFor('window.__test && window.__test.networkManager && window.__test.networkManager.isConnected()', 90000);
  await c.waitFor('window.__test.terrain && isFinite(window.__test.terrain.getHeight(0,0))', 60000);
  await c.waitFor('typeof window.__cdlodSeams === "function"', 30000);
  await new Promise((r) => setTimeout(r, 5000)); // cdlod compile settle
  const tp = (x: number, z: number, up: number) =>
    `(() => { const p = window.__test.player;
      const h = window.__test.terrain.getHeight(${x}, ${z});
      p.pos.set(${x}, h + ${up}, ${z}); p.vel.set(0,0,0);
      p.syncMovement && p.syncMovement(); p.markTeleport && p.markTeleport(); })()`;
  // Sweep: the morph state at a boundary depends on eye distance, so scan
  // from a spread of positions across the map, low eye height.
  const spots: [number, number][] = [
    [0, 0], [150, 0], [-150, 100], [0, 200], [250, 250], [-250, -100], [100, -300],
  ];
  let worstJump = 0, worstSpot = '';
  for (const [x, z] of spots) {
    await c.page.evaluate(tp(x, z, 1.7));
    await new Promise((r) => setTimeout(r, 1500)); // selection + morph settle
    const out = await c.page.evaluate('JSON.stringify(window.__cdlodSeams())');
    const r = JSON.parse(out);
    console.log(`[${tag}] eye(${x},${z}): maxJump=${r.maxJump_m}m @(${r.maxAt}) over0.1m=${r.over01m} over0.3m=${r.over03m} over1m=${r.over1m} checked=${r.checked}`);
    if (r.maxJump_m > worstJump) { worstJump = r.maxJump_m; worstSpot = `${x},${z}`; }
  }
  console.log(`[${tag}] WORST: ${worstJump}m from eye(${worstSpot})`);
  await closeClient(c);
} finally { await stack.down(); }
