/** _intelprobe.ts - does the server stamp intel, and does it arrive? */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&bots=6&mode=headhunt&map=rimrock&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected - wrapping onIntel, sampling 16s');
  await client.page.evaluate(`(() => {
    const nm = window.__test.networkManager;
    window.__iLog = [];
    window.__wiredNull = nm.onIntel === null;
    const orig = nm.onIntel ? nm.onIntel.bind(nm) : null;
    nm.onIntel = (seen, mem) => {
      window.__iLog.push({ t: performance.now() | 0, seen: seen.length, mem: mem.length, ids: seen.slice(0, 8).map((c) => c.id) });
      orig?.(seen, mem);
    };
  })()`);
  await sleep(16000);
  const out = await client.test<string>(`JSON.stringify({ wiredNull: window.__wiredNull, log: window.__iLog.slice(0, 8), total: window.__iLog.length })`);
  console.log('intel wire truth:', out);
} finally {
  await closeClient(client);
}
