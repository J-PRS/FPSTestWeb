// In-production leakWatch patch interception test - 90s, no soak.
// Run: bun _tools/e2e/_leaktest.ts
import { launchClient, closeClient } from './browser.ts';

const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1';
const client = await launchClient(URL);
try {
  await client.page.waitForFunction('window.__leakTest', { timeout: 120000 });
  const r = await client.page.evaluate('window.__leakTest()');
  console.log('in-production self test:', r);
  // and the live counters right now
  const truth = await client.page.evaluate('window.__leaks ? window.__leaks().disposeTruth : "none"');
  console.log('live disposeTruth:', truth);
  // Combat soak 100s, then the conservation-vs-truth split in one read.
  await new Promise((r) => setTimeout(r, 100000));
  const shock = await client.page.evaluate('window.__shockLife ? window.__shockLife() : "none"');
  const truth2 = await client.page.evaluate('window.__leaks ? window.__leaks().disposeTruth : "none"');
  const lk = await client.page.evaluate('window.__leaks ? JSON.stringify({orphans: window.__leaks().orphansNow, top: window.__leaks().topSites.slice(0,2).map((t) => t.orphans + t.kind)}) : "none"');
  console.log('after 100s combat - shockLife:', shock);
  console.log('after 100s combat - disposeTruth:', truth2);
  console.log('after 100s combat - leaks:', lk);
} finally {
  await closeClient(client);
}
