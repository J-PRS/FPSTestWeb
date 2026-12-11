// Post-fix verification: OFFLINE enemy+own plants must now carry IFF
// dots (previously impossible - serverId undefined offline forever).
import { launchClient, closeClient } from './browser.ts';
const client = await launchClient('http://localhost:5400/');
try {
  await client.waitFor('window.__test && window.__test.player && window.__test.player.pos', 30000);
  await new Promise((r) => setTimeout(r, 3000));
  const out = await client.page.evaluate(() => {
    try {
      const t = (window as any).__test;
      const p = t.player;
      const d = t.entities.deployables;
      const px = p.pos.x, pz = p.pos.z;
      const yaw = p.yaw;
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      const at = (dist: number, side: number) => {
        const x = px + fx * dist + Math.cos(yaw) * side;
        const z = pz + fz * dist - Math.sin(yaw) * side;
        return { x, y: t.terrain.getHeight(x, z), z };
      };
      // fake enemy owner shaped enough for the adopter paths (pos/energy/heal)
      const enemy = { id: 'enemy1', team: 'bravo', pos: { x: 0, y: 0, z: 0 }, addEnergy: () => undefined, heal: () => undefined };
      d.plantFor('turret', at(12, 0), enemy as any);
      d.plantFor('mine', at(9, -4), enemy as any);
      d.plantFor('turret', at(8, 6), undefined as any); // own plant
      p.pitch = 0;
      return JSON.stringify({ planted: d.items.length });
    } catch (e: any) { return 'ERR: ' + (e && e.message); }
  });
  console.log(out);
  await new Promise((r) => setTimeout(r, 2500));
  const dom = await client.page.evaluate(() => {
    const els = [...document.querySelectorAll('.player-indicator')] as HTMLElement[];
    return JSON.stringify({
      total: els.length,
      deploy: els.filter((e) => e.className.includes('deploy')).map((e) => ({ cls: e.className, t: e.style.transform.slice(0, 50) })),
    });
  });
  console.log('indicators:', dom);
  await client.page.screenshot({ path: '_iff_fixed.png' });
  console.log('shot _iff_fixed.png');
} finally { await closeClient(client); }
