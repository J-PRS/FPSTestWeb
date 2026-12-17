/** _tier.ts - what transport does a plain default client actually land on? */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&mode=headhunt&map=rimrock');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(3000);
  const tier = await client.test<string>(`(() => {
    const nm = window.__test.networkManager;
    const ws = nm.ws ?? nm.adapter ?? nm.conn;
    return JSON.stringify({
      wsTier: ws?.tier, keys: ws ? Object.keys(ws).filter((k) => /tier|wt|udp|transport/i.test(k)) : [],
      nmTier: nm.tier, nmKeys: Object.keys(nm).filter((k) => /tier|transport/i.test(k)),
    });
  })()`);
  console.log('tier probe:', tier);
  const dump = await client.test<string>(`(() => {
    const fn = window.__test.altQ ?? window.__test.diag ?? window.__test.dump;
    return typeof fn === 'function' ? String(fn()).slice(0, 400) : 'no dump fn: ' + Object.keys(window.__test).filter((k) => /dump|diag|altq/i.test(k)).join(',');
  })()`);
  console.log('dump head:', dump);
} finally {
  await closeClient(client);
}
