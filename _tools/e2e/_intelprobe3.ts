/** _intelprobe3.ts - the full marker chain in one snapshot: intel contacts,
 *  replica truth (owner/team), the friendly gate evaluation, and the actual
 *  DOM indicator elements. Where the chain breaks is where the dots die. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&bots=6&mode=headhunt&map=rimrock&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected - settling 14s');
  await sleep(14000);
  const out = await client.test<string>(`(() => {
    const dep = window.__test.entities.deployables;
    const nm = window.__test.networkManager;
    const replicas = [...dep.remotes.replicas()].map(([id, i]) => ({
      id, kind: i.kind, owner: i.owner ?? null, team: i.team ?? null, dead: i.dead,
      pos: { x: +i.pos.x.toFixed(1), y: +i.pos.y.toFixed(1), z: +i.pos.z.toFixed(1) },
    }));
    const dom = [...document.querySelectorAll('.player-indicator')].map((el) => ({
      cls: el.className, hidden: el.classList.contains('hidden'),
      xy: el.style.left + ',' + el.style.top,
    }));
    return new Promise((resolve) => {
      const orig = nm.onIntel ? nm.onIntel.bind(nm) : null;
      nm.onIntel = (seen, mem) => {
        nm.onIntel = orig;
        orig?.(seen, mem);
        resolve(JSON.stringify({
          myId: nm.localPlayerId,
          myTeam: window.__test.player?.team ?? null,
          intelDeploy: seen.filter((c) => c.id.startsWith('deploy:')).map((c) => c.id),
          intelAll: seen.length,
          replicas,
          domIndicators: dom,
          domCount: dom.length,
          mode: new URLSearchParams(location.search).get('mode'),
        }));
      };
      setTimeout(() => resolve(JSON.stringify({ err: 'no intel 3s', replicas, domCount: dom.length })), 3000);
    });
  })()`);
  console.log('chain truth:', out);
} finally {
  await closeClient(client);
}
