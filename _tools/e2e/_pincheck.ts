// Pin-theory verification: count scene materials carrying an own-property
// dispose (the bootWarmup pinning signature). High count = theory sealed.
import { launchClient, closeClient } from './browser.ts';

const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1';
const client = await launchClient(URL);
try {
  await client.page.waitForFunction('window.__leakTest && window.__scene', { timeout: 120000 });
  await new Promise((r) => setTimeout(r, 25000));
  const r = await client.page.evaluate(`(() => {
    let total = 0; let own = 0; let shockTotal = 0; let shockOwn = 0;
    const kinds = {};
    window.__scene.traverse((o) => {
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) {
        total += 1;
        const has = Object.prototype.hasOwnProperty.call(m, 'dispose');
        if (has) { own += 1; }
        const k = m.constructor.name + (has ? ' PINNED' : '');
        kinds[k] = (kinds[k] || 0) + 1;
        if (m.constructor.name === 'ShaderMaterial' || m.constructor.name === 'SpriteMaterial') {
          shockTotal += 1;
          if (has) { shockOwn += 1; }
        }
      }
    });
    return JSON.stringify({ total, ownDispose: own, shaderSpriteTotal: shockTotal, shaderSpritePinned: shockOwn, kinds });
  })()`);
  console.log('pincheck:', r);
} finally {
  await closeClient(client);
}
