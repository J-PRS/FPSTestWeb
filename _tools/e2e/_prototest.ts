// Prototype-split test: dispose a clone of a GAME-created material and
// check whether the leakWatch patch counts it. leakWatch-created materials
// count (self-test proved); if game-created ones don't, the game runs a
// second three.js realm regardless of what bundle inspection shows.
import { launchClient, closeClient } from './browser.ts';

const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=2&autopilot=1';
const client = await launchClient(URL);
try {
  await client.page.waitForFunction('window.__leakTest && window.__scene', { timeout: 120000 });
  await new Promise((r) => setTimeout(r, 8000));
  const r = await client.page.evaluate(`(() => {
    const before = window.__leaks().disposeTruth;
    const scene = window.__scene;
    let mat = null;
    scene.traverse((o) => { if (!mat && o.material && !Array.isArray(o.material)) { mat = o.material; } });
    if (!mat) { return 'no material found in scene'; }
    const clone = mat.clone();
    clone.dispose();
    const after = window.__leaks().disposeTruth;
    return 'before=' + before + ' after=' + after + ' matCtor=' + mat.constructor.name;
  })()`);
  console.log('game-material dispose test:', r);
} finally {
  await closeClient(client);
}
