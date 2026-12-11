// Live-wire IFF probe v2: join local server, throw the pack item through
// the real input path (pod fly -> land -> sendDeploy claim -> server echo
// -> ackLocal), then verify the green own-plant dot appears.
import { launchClient, closeClient } from './browser.ts';
const client = await launchClient('http://localhost:5400/?room=iffprobe2&bots=4');
try {
  await client.waitFor('window.__test && window.__test.player && window.__test.player.pos', 30000);
  await new Promise((r) => setTimeout(r, 4000));
  const setup = await client.page.evaluate(() => {
    try {
      const t = (window as any).__test;
      const p = t.player;
      p.packItem = 'turret';
      p.pitch = -0.3; // lob at the ground ahead
      p.beltCharges = 8;
      t.entities.deployables.deploy();
      return JSON.stringify({ pack: p.packItem, belt: p.beltCharges, connected: t.networkManager.isConnected(), throwLock: p.throwLockT });
    } catch (e: any) { return 'ERR: ' + (e && e.message); }
  });
  console.log('setup:', setup);
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const out = await client.page.evaluate(() => {
      try {
        const t = (window as any).__test;
        const d = t.entities.deployables;
        const els = [...document.querySelectorAll('.player-indicator')] as HTMLElement[];
        return JSON.stringify({
          replicas: [...d.remoteReplicas().keys()],
          localItems: d.items.map((i: any) => ({ kind: i.kind, sid: i.serverId, dead: !!i.dead, owner: i.owner })),
          deployDots: els.filter((e) => e.className.includes('deploy')).map((e) => e.className),
          belt: t.player.beltCharges,
        });
      } catch (e: any) { return 'ERR: ' + (e && e.message); }
    });
    console.log(`t+${(i + 1) * 3}s:`, out);
  }
  await client.page.screenshot({ path: '_iff_live.png' });
} finally { await closeClient(client); }
