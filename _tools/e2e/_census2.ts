/** _census2.ts - headhunt-1 with MAP-DEFAULT bots (what the user's lobby
 *  pick actually mints) - census players + enemy deployables + intel. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&mode=headhunt&map=rimrock');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await sleep(12000);
  const pop = await client.test<string>(`(() => {
    const nm = window.__test.networkManager;
    const ps = [...nm.getPlayers().values()];
    const me = nm.netId;
    const dep = window.__test.entities.deployables;
    const reps = dep ? [...dep.remotes.replicas().values()] : [];
    const myTeam = ps.find((p) => p.netId === me)?.team;
    return JSON.stringify({
      me, myTeam,
      total: ps.length,
      bots: ps.filter((p) => String(p.netId).startsWith('BOT')).length,
      teamCount: ps.reduce((m, p) => { m[p.team ?? '?'] = (m[p.team ?? '?'] ?? 0) + 1; return m; }, {}),
      replicaN: reps.length,
      enemyReps: reps.filter((r) => r.team && r.team !== myTeam).length,
      friendlyReps: reps.filter((r) => r.team && r.team === myTeam).length,
      teamlessReps: reps.filter((r) => !r.team).length,
      kinds: reps.map((r) => r.kind + ':' + (r.team ?? 'no-team')).slice(0, 12),
    });
  })()`);
  console.log('census:', pop);
} finally {
  await closeClient(client);
}
