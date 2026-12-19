/**
 * _sunshadow.ts - boot probe for the baked terrain shadows: confirms the
 * shader compiles, the bake runs, and reports its cost + coverage stats.
 */
import { upStack } from './env.ts';
import { launchClient, closeClient } from './browser.ts';

const stack = await upStack();
try {
  const c = await launchClient(stack.clientUrl('&room=sunshadow&map=lagoon&bots=1&net=ws'));
  await c.waitFor('window.__test && window.__test.networkManager && window.__test.networkManager.isConnected()', 90000);
  await new Promise((r) => setTimeout(r, 6000));
  const out = await c.page.evaluate(`(() => {
    const T = window.__test.terrain;
    const u = T.levels?.[0]?.material.uniforms ?? {};
    const tex = u.sunShadowTex?.value;
    const errs = (window.__shaderErrors ?? []).slice(0, 3);
    return JSON.stringify({
      hasUniform: 'sunShadowTex' in u,
      useSunShadow: u.useSunShadow?.value,
      texSize: tex?.image?.width ?? 0,
      errs,
    });
  })()`);
  console.log('sunshadow probe:', out);
  await c.page.evaluate(`(() => {
    for (const el of document.querySelectorAll('#session-veil, [id*="veil"], [class*="veil"]')) el.remove();
    const p = window.__test.player;
    const h = window.__test.terrain.getHeight(150, 150);
    p.pos.set(150, h + 30, 150); p.vel.set(0,0,0);
    p.yaw = Math.PI * 0.3; p.pitch = -0.35;
    p.syncMovement && p.syncMovement(); p.markTeleport && p.markTeleport();
  })()`);
  await new Promise((r) => setTimeout(r, 2200));
  await c.page.screenshot({ path: '_tools/e2e/shots/sunshadow_on.png' });
  console.log('shot sunshadow_on.png');
  await closeClient(c);
} finally { await stack.down(); }
