/** _turretaim.ts - plant a sentry mid-brawl in a bot room, then compare the
 *  head's yaw against the true bearing to the server-named victim. Online
 *  the wire turretShot drives aimOverride - if head rotation never tracks,
 *  the replica slew chain is broken. */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5500/?debug&room=turretaim4&bots=8&mode=dm&map=rimrock';
const client = await launchClient(url);
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected - mid-map teleport, planting turret...');
  await sleep(3000);
  const spot = await client.page.evaluate(`(() => {
    const rp = window.__test.world.remotePlayers;
    let first = null;
    if (rp) { for (const [, r] of rp) { first = r; break; } }
    return first ? [first.position.x, first.position.y, first.position.z] : null;
  })()`);
  console.log('planting next to bot at', JSON.stringify(spot));
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    const at = ${JSON.stringify(spot)} || [-140, 90, -500];
    p.pos.set(at[0] + 8, at[1] + 15, at[2] + 8);
    p.packItem = 'turret';
    p.beltCharges = 10;
    p.yaw = 0; p.pitch = -0.5;
    window.__test.entities.deployables.deploy();
  })()`);
  await sleep(2000);
  const inj = await client.page.evaluate(`(() => {
    const d = window.__test.entities.deployables;
    const it = (d.items ?? []).find((x) => x.kind === 'turret' && !x.dead);
    if (!it || it.serverId === undefined) {return 'no-item-or-serverid';}
    const rp = window.__test.world.remotePlayers;
    let victim = null;
    if (rp) { for (const [pid] of rp) { victim = pid; break; } }
    if (!victim) {return 'no-victim';}
    d.remoteTurretShot(it.serverId, victim);
    return 'injected id=' + it.serverId + ' victim=' + victim;
  })()`);
  console.log('inject:', inj);
  for (let i = 0; i < 12; i++) {
    await sleep(500);
    const st = await client.page.evaluate(`(() => {
      const d = window.__test.entities.deployables;
      const it = (d.items ?? []).find((x) => x.kind === 'turret' && !x.dead);
      if (!it) {return { stage: 'no-local-item', keys: (d.items ?? []).map((x) => x.kind) };}
      const v = it.v;
      const head = v.head;
      const out = {
        stage: 'tick',
        yaw: head ? +head.rotation.y.toFixed(2) : null,
        pitch: head ? +head.rotation.x.toFixed(2) : null,
        override: v.aimOverride ? [+v.aimOverride.x.toFixed(1), +v.aimOverride.y.toFixed(1), +v.aimOverride.z.toFixed(1)] : null,
        pos: [+it.pos.x.toFixed(1), +it.pos.y.toFixed(1), +it.pos.z.toFixed(1)],
        serverId: it.serverId ?? null,
      };
      let nb = null;
      const rp = window.__test.world.remotePlayers;
      if (rp) { for (const [, r] of rp) { const dx = r.position.x - it.pos.x, dz = r.position.z - it.pos.z; const d = Math.hypot(dx, dz); if (!nb || d < nb.d) {nb = { d: +d.toFixed(1) };} } }
      out.nearBot = nb;
      if (out.override && head) {
        const dx = v.aimOverride.x - it.pos.x, dz = v.aimOverride.z - it.pos.z;
        out.wantYaw = +Math.atan2(dx, dz).toFixed(2);
      }
      return out;
    })()`);
    console.log(`t=${(i * 0.5).toFixed(1)}s`, JSON.stringify(st));
  }
} finally {
  await closeClient(client);
}
