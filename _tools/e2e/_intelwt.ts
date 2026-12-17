/** _intelwt.ts - measure intel feed arrival over the REAL default transport
 *  (wt, not net=ws): fire rate, contact keys, transport tier. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&bots=6&mode=headhunt&map=rimrock');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  const tier = "skip";
  console.log('diag line0:', tier);
  console.log('listening 20s...');
  const feed = await client.test<string>(`new Promise((resolve) => {
    const nm = window.__test.networkManager;
    const orig = nm.onIntel ? nm.onIntel.bind(nm) : null;
    const rows = [];
    let n = 0, depSeen = 0, depMem = 0;
    nm.onIntel = (seen, mem) => {
      orig?.(seen, mem);
      n += 1;
      depSeen += seen.filter((c) => c.id.startsWith('deploy:')).length;
      depMem += mem.filter((c) => c.id.startsWith('deploy:')).length;
      if (rows.length < 6) {rows.push({ at: Math.round(performance.now() / 1000), seen: seen.length, mem: mem.length, keys: [...seen, ...mem].map((c) => c.id).slice(0, 8) });}
    };
    setTimeout(() => resolve(JSON.stringify({ intelMsgs: n, depSeen, depMem, rows })), 20000);
  })`);
  console.log('feed:', feed);
  const tierNow = await client.test<string>(`String(window.__test.networkManager.transportTier ?? window.__test.networkManager.tier ?? (window.__test.networkManager.wt ? "wt?" : "unknown"))`);
  console.log('transport tier:', tierNow);
} finally {
  await closeClient(client);
}
