/** _intelprobe2.ts - intel ids vs replica ids: does the body exist for the contact? */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&bots=6&mode=headhunt&map=rimrock&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected - settling 12s then cross-referencing intel vs replicas');
  await sleep(12000);
  const out = await client.test<string>(`(() => {
    const dep = window.__test.entities.deployables;
    const repIds = [...dep.remotes.replicas().keys()];
    const itemKinds = [...dep.remotes.replicas().values()].map((i) => i.kind);
    // Capture the next intel message live
    return new Promise((resolve) => {
      const nm = window.__test.networkManager;
      const orig = nm.onIntel ? nm.onIntel.bind(nm) : null;
      nm.onIntel = (seen, mem) => {
        nm.onIntel = orig;
        orig?.(seen, mem);
        resolve(JSON.stringify({
          intelDeployIds: seen.filter((c) => c.id.startsWith('deploy:')).map((c) => c.id),
          replicaIds: repIds,
          replicaKeys: repIds.map((id) => 'deploy:' + id),
          replicaKinds: itemKinds,
          itemCount: dep.items.length,
          remoteCount: repIds.length,
        }));
      };
      setTimeout(() => resolve(JSON.stringify({ err: 'no intel within 3s', replicaIds: repIds, remoteCount: repIds.length })), 3000);
    });
  })()`);
  console.log('xref truth:', out);
} finally {
  await closeClient(client);
}
