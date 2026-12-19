/**
 * _sunshadowcmp.ts - before/after screenshots of the baked terrain
 * shadows, same boot same camera: toggles the useSunShadow uniform live.
 */
import { upStack } from './env.ts';
import { launchClient, closeClient } from './browser.ts';

const stack = await upStack();
try {
  const c = await launchClient(stack.clientUrl('&room=sscmp&map=lagoon&bots=1&net=ws'));
  await c.waitFor('window.__test && window.__test.networkManager && window.__test.networkManager.isConnected()', 90000);
  await new Promise((r) => setTimeout(r, 6000));
  await c.page.evaluate(`(() => {
    for (const el of document.querySelectorAll('#session-veil, [id*="veil"], [class*="veil"]')) el.remove();
    const p = window.__test.player;
    const h = window.__test.terrain.getHeight(150, 150);
    p.pos.set(150, h + 25, 150); p.vel.set(0,0,0);
    p.yaw = Math.PI * 0.3; p.pitch = -0.28;
    p.syncMovement && p.syncMovement(); p.markTeleport && p.markTeleport();
  })()`);
  await new Promise((r) => setTimeout(r, 2500));
  const setU = (v) => `(() => {
    for (const l of window.__test.terrain.levels) { l.material.uniforms.useSunShadow.value = ${v}; }
  })()`;
  await c.page.evaluate(setU(1));
  await new Promise((r) => setTimeout(r, 600));
  await c.page.screenshot({ path: '_tools/e2e/shots/sscmp_on.png' });
  await c.page.evaluate(setU(0));
  await new Promise((r) => setTimeout(r, 600));
  await c.page.screenshot({ path: '_tools/e2e/shots/sscmp_off.png' });
  console.log('shots sscmp_on.png sscmp_off.png');
  await closeClient(c);
} finally { await stack.down(); }
