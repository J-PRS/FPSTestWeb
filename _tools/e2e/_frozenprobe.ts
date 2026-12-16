// Frozen-node census - proves the vm matrix-freeze is live in the real
// scene: counts matrixAutoUpdate=false nodes under the viewmodel root.
import { launchClient, closeClient } from './browser.ts';

const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1';
const client = await launchClient(URL, { preload: "localStorage.setItem('fps-autoq','false')" });
await new Promise((r) => setTimeout(r, 15000));

const out = await client.page.evaluate((): unknown => {
  const scene = (window as unknown as { __scene?: { traverse: (cb: (o: never) => void) => void } }).__scene
    ?? (window as unknown as { world?: { scene?: { traverse: (cb: (o: never) => void) => void } } }).world?.scene;
  if (!scene?.traverse) { return { error: 'no scene handle' }; }
  let total = 0, frozen = 0, frozenVisible = 0, hiddenUnfrozen = 0;
  scene.traverse((o: { matrixAutoUpdate?: boolean; visible?: boolean }): void => {
    total += 1;
    if (o.matrixAutoUpdate === false) {
      frozen += 1;
      if (o.visible) {frozenVisible += 1;}
    } else if (o.visible === false) {
      hiddenUnfrozen += 1;
    }
  });
  // Attribute frozen-but-visible nodes: root ancestor chain + type, so we
  // can tell deliberate engine freezes (instanced/merged statics) from a
  // vm weapon that stayed frozen while armed (sway/anim breakage).
  const fv = new Map();
  scene.traverse((o) => {
    if (o.matrixAutoUpdate !== false || !o.visible) {return;}
    let chain = [];
    let p = o;
    while (p) { chain.unshift(p.name || p.type); p = p.parent; }
    const key = chain.slice(0, 4).join('<') + '|' + o.type;
    fv.set(key, (fv.get(key) ?? 0) + 1);
  });
  const fvList = [...fv.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  return { total, frozen, frozenVisible, hiddenUnfrozen, fvList };
});
console.log(JSON.stringify(out));
await closeClient(client);
