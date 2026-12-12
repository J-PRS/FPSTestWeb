import { launchClient, closeClient } from './browser.ts';
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
await new Promise((r): void => { setTimeout(r, 8000); });
try {
  const cdp = await c.page.createCDPSession();
  await cdp.send('Emulation.setCPUThrottlingEnabled', { rate: 6 });
  console.log('CDP-OK');
} catch (e) { console.log('CDP-FAIL ' + String(e).slice(0, 200)); }
await closeClient(c);
process.exit(0);
