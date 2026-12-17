import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5500/?debug&offline&bots=6&mode=dm&map=crossfire&autopilot=1&pinweap=50';
const client = await launchClient(url);
try {
  await client.waitFor(`window.__trailDump`, 30000);
  await sleep(8000);
  const raw = await client.page.evaluate(`(() => {
    const d = window.__trailDump();
    const sizes = {};
    for (const [k, v] of Object.entries(d)) { if (Array.isArray(v) && v.length) { sizes[k] = v.length; } }
    const ribbons = (d.ribbons ?? []).slice(0, 3);
    const rows = (d.rows ?? []).slice(0, 2);
    return JSON.stringify({ sizes, ribbons, rows });
  })()`);
  console.log(String(raw).slice(0, 2000));
} finally {
  await closeClient(client);
}
