import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&mode=headhunt&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(3000);
  const out = await client.page.evaluate(`(() => {
    const dep = window.__test.entities.deployables;
    const raw = window.__test.netDeployables ? window.__test.netDeployables() : 'no-fn';
    const entries = raw instanceof Map ? [...raw.entries()] : Array.isArray(raw) ? raw : [];
    const list = entries.map((e) => {
      const it = e[1] ?? e;
      return { id: e[0] ?? it.serverId, kind: it.kind, owner: String(it.owner ?? '').slice(0, 14), pos: it.pos ? [+it.pos.x.toFixed(2), +it.pos.y.toFixed(2), +it.pos.z.toFixed(2)] : null, dead: !!it.dead };
    });
    // also scan remote players in room to confirm shared room
    const remotes = Object.keys(window.__test.remotes ?? {});
    return {
      room: window.__test.networkManager?.roomName ?? window.location.search,
      nRemote: remotes.length, remotes: remotes.slice(0, 12),
      nDeploy: list.length,
      inv: list.filter((d) => d.kind === 'invstation'),
      kinds: list.map((d) => d.kind).slice(0, 30),
    };
  })()`);
  console.log(JSON.stringify(out, null, 1));
} finally {
  await closeClient(client);
}
