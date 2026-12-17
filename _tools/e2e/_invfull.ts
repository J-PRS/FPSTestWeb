/** _invfull.ts - THE test: throw steep (retry until seated - slope glances
 *  eat pods by design), walk on in small steps, does it ACTIVATE?
 *  Verdicts: magnet snap (planar -> 0 + freeze) + server scan log truth. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&mode=headhunt&map=rimrock&bots=0');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await sleep(1500);
  // Throw until one seats (max 4 tries) - steep throws on cliffy spawn
  // terrain can glance off and expire by design.
  let st: { x: number; y: number; z: number } | null = null;
  for (let attempt = 1; attempt <= 4 && !st; attempt += 1) {
    await client.test<string>(`(() => {
      const p = window.__test.player;
      p.packItem = 'invstation'; p.beltCharges = 10; p.vel.set(0, 0, 0); p.pitch = -1.2; p.throwLockT = 0;
      window.__test.entities.deployables.deploy();
      return 'ok';
    })()`);
    for (let w = 0; w < 12 && !st; w += 1) {
      await sleep(300);
      const seat = await client.test<string>(`(() => {
        const it = window.__test.entities.deployables.items.find((i) => i.kind === 'invstation');
        return it ? JSON.stringify({ x: it.pos.x, y: it.pos.y, z: it.pos.z }) : '';
      })()`);
      if (seat) {st = JSON.parse(seat);}
    }
    console.log(`attempt ${attempt}: ${st ? 'seated' : 'no item'}`);
  }
  if (!st) {throw new Error('4 throws, zero seats - the throw itself is broken');}
  console.log('station seated at:', JSON.stringify(st));
  // Walk on in small steps.
  for (let step = 0; step < 40; step += 1) {
    const r = await client.test<string>(`(() => {
      const p = window.__test.player;
      const dx = ${st!.x} - p.pos.x, dz = ${st!.z} - p.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.05) {
        p.pos.x += (dx / d) * 0.1;
        p.pos.z += (dz / d) * 0.1;
      }
      return JSON.stringify({ planar: +d.toFixed(2), pos: p.pos.toArray().map((v) => +v.toFixed(2)) });
    })()`);
    if (step % 8 === 0) {console.log('walk:', r);}
    if (JSON.parse(r).planar < 0.08) {console.log('walk: ON PLATE', r); break;}
    await sleep(100);
  }
  console.log('watching 12s for magnet+channel...');
  await client.test<string>`(() => { window.__test.player.pitch = -0.35; return 'ok'; })()`;
  for (let i = 0; i < 24; i += 1) {
    await sleep(500);
    const s = await client.test<string>(`(() => {
      const p = window.__test.player;
      const dx = ${st!.x} - p.pos.x, dz = ${st!.z} - p.pos.z;
      return JSON.stringify({ planar: +Math.hypot(dx, dz).toFixed(2), pos: p.pos.toArray().map((v) => +v.toFixed(2)) });
    })()`);
    console.log('watch:', s);
  }
} finally {
  console.log("DONE - browser left open for inspection, close it when done");
}
