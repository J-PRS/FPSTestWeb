/** _intelshot.ts - teleport before a detected enemy deployable, face it,
 *  screenshot - do the red dots actually render on localhost? */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&bots=6&mode=headhunt&map=rimrock&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected - settling 15s for detection sweeps');
  await sleep(15000);
  // Find a replica the intel feed currently stamps - seen OR mem (statics
  // linger 60s in mem, so the interesting deploy contacts live there).
  const target = await client.test<string>(`new Promise((resolve) => {
    const nm = window.__test.networkManager;
    const orig = nm.onIntel ? nm.onIntel.bind(nm) : null;
    nm.onIntel = (seen, mem) => {
      nm.onIntel = orig;
      orig?.(seen, mem);
      const dep = window.__test.entities.deployables;
      const all = [...seen, ...mem];
      for (const c of all) {
        if (!c.id.startsWith('deploy:')) {continue;}
        const id = +c.id.slice(7);
        const item = dep.remotes.replicas().get(id);
        if (item) {resolve(JSON.stringify({ id, x: c.x, y: c.y, z: c.z, rx: item.pos.x, rz: item.pos.z, kind: item.kind, team: item.team, mine: item.owner === window.__test.netId })); return;}
      }
      resolve(JSON.stringify({ err: 'no stamped replica', seen: seen.map((c) => c.id), mem: mem.map((c) => c.id) }));
    };
    setTimeout(() => resolve(JSON.stringify({ err: 'no intel 3s' })), 3000);
  })`);
  console.log('target:', target);
  const t = JSON.parse(target);
  if (t.err) {throw new Error(t.err + ' ' + JSON.stringify(t));}
  // Stand 12m south of it, eye height, face north toward it.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    const ty = window.__test.terrain.getRenderedHeight(${t.x}, ${t.z} + 12);
    p.pos.set(${t.x}, ty + 1.8, ${t.z} + 12);
    p.vel.set(0, 0, 0);
    p.markTeleport?.();
    p.yaw = Math.PI; // forward = (sin, _, cos) -> -z toward target
    p.pitch = 0;
  })()`);
  await sleep(2500); // a sweep or two with guaranteed LOS
  const domNow = await client.test<string>(`JSON.stringify([...document.querySelectorAll('.player-indicator.deploy')].map((el) => ({
    cls: el.className, tr: el.style.transform, offscreen: el.classList.contains('offscreen'),
    rect: JSON.parse(JSON.stringify(el.getBoundingClientRect())),
  })))`);
  console.log('deploy dom at shot:', domNow);
  await client.page.screenshot({ path: 'C:/TEMP/_WEB/FPSWebTest/_scratch/intelshot.png' });
  console.log('shot saved');
} finally {
  await closeClient(client);
}
