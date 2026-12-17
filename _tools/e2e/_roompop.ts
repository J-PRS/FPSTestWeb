/** _roompop.ts - join the way the user does (plain :5500, no url params)
 *  and census the room: humans, bots, teams, deployables. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await sleep(6000);
  const pop = await client.test<string>(`(() => {
    const ps = [...window.__test.networkManager.getPlayers().values()];
    const dep = window.__test.entities.deployables;
    return JSON.stringify({
      players: ps.length,
      bots: ps.filter((p) => p.netId?.startsWith?.('BOT') || p.isBot).length,
      names: ps.map((p) => p.netId ?? p.name).slice(0, 14),
      replicas: dep ? [...dep.remotes.replicas().values()].map((r) => r.kind + ':' + (r.team ?? '?')).slice(0, 14) : [],
      replicaN: dep ? dep.remotes.replicas().size : -1,
    });
  })()`);
  console.log('plain-join census:', pop);
} finally {
  await closeClient(client);
}
