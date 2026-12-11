// Verify the Alt+Q census additions land in the dump: plant deployables,
// read window.__lastDump (?autodump), grep the new census lines.
import { launchClient, closeClient } from './browser.ts';
const client = await launchClient('http://localhost:5400/?autodump=3');
try {
  await client.waitFor('window.__test && window.__test.player && window.__test.player.pos', 30000);
  await new Promise((r) => setTimeout(r, 3500));
  await client.page.evaluate(() => {
    const t = (window as any).__test;
    const p = t.player;
    const d = t.entities.deployables;
    const px = p.pos.x, pz = p.pos.z;
    const yaw = p.yaw;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const x = px + fx * 12, z = pz + fz * 12;
    const enemy = { id: 'enemy1', team: 'bravo', pos: { x: 0, y: 0, z: 0 }, addEnergy: () => undefined, heal: () => undefined };
    d.plantFor('turret', { x, y: t.terrain.getHeight(x, z), z }, enemy as any);
  });
  await new Promise((r) => setTimeout(r, 4500));
  const dump = await client.page.evaluate(() => {
    const d = (window as any).__lastDump;
    if (!d) {return 'NO DUMP YET';}
    const lines = Array.isArray(d) ? d : (d.rows ?? String(d));
    return (Array.isArray(lines) ? lines : [lines]).filter((l: string) =>
      /^(intel|intelkeys|indicators|hpbars|  )/.test(l)).join('\n');
  });
  console.log('--- census lines from live dump ---');
  console.log(dump);
} finally { await closeClient(client); }
