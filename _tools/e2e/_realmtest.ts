// Realm/identity interrogation of a live shockDome material: is its
// dispose the same function object as a known-good material's dispose?
import { launchClient, closeClient } from './browser.ts';

const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1';
const client = await launchClient(URL);
try {
  await client.page.waitForFunction('window.__leakTest && window.__scene', { timeout: 120000 });
  // let combat start so shockdomes exist
  await new Promise((r) => setTimeout(r, 15000));
  const r = await client.page.evaluate(`(() => {
    const scene = window.__scene;
    let shock = null;
    let other = null;
    scene.traverse((o) => {
      if (!shock && o.userData && o.userData.dbg && o.userData.dbg.label === 'shockDome') { shock = o; }
      if (!other && o.material && !Array.isArray(o.material) && !(o.userData.dbg && o.userData.dbg.label === 'shockDome') && o.material.constructor.name === 'MeshStandardMaterial') { other = o; }
    });
    if (!shock) { return 'no shockDome in scene right now - retry'; }
    const m = shock.material;
    const proto = Object.getPrototypeOf(m);
    const chain = [];
    for (let p = m; p; p = Object.getPrototypeOf(p)) { chain.push(p.constructor ? p.constructor.name : '?'); if (chain.length > 6) { break; } }
    const own = m.hasOwnProperty('dispose');
    // behavioral: fresh instance of the same constructor - does dispose hit the patch?
    const before = window.__leaks().disposeTruth;
    const fresh = new m.constructor();
    fresh.dispose();
    const mid = window.__leaks().disposeTruth;
    // and the sprite core material
    let spriteInfo = 'none';
    scene.traverse((o) => { if (spriteInfo === 'none' && o.isSprite && o.material) {
      const sm = o.material;
      const f2 = new sm.constructor();
      f2.dispose();
      const after2 = window.__leaks().disposeTruth;
      spriteInfo = sm.constructor.name + ' ownDispose=' + sm.hasOwnProperty('dispose') + ' truthAfterSprite=' + after2;
    }});
    // compare function identity shock-mat-dispose vs fresh-instance dispose
    const sameFn = m.dispose === fresh.dispose;
    return JSON.stringify({
      shockCtor: m.constructor.name,
      chain: chain.join('<-'),
      ownDisposeProp: own,
      sameFnAcrossInstances: sameFn,
      truthBefore: before,
      truthAfterFreshDispose: mid,
      sprite: spriteInfo,
    });
  })()`);
  console.log('realmtest:', r);
} finally {
  await closeClient(client);
}
