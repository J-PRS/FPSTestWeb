import { launchClient, closeClient } from './browser.ts';

// Visual zombie verification: join mid-combat, let the fight develop,
// then screenshot the sky. The census numbers said zero - this is what
// the numbers look like. 4 shots: join+5s, +20s, +45s, +70s.
const c = await launchClient('http://localhost:5500/?room=headhunt-1&autopilot=1');
for (const [tag, wait] of [['join5', 5000], ['join20', 15000], ['join45', 25000], ['join70', 25000]] as const) {
  await new Promise((r): void => { setTimeout(r, wait); });
  await c.page.screenshot({ path: `C:/TEMP/_WEB/FPSWebTest/_tools/e2e/_sky_${tag}.png` });
  console.log('SHOT', tag);
}
await closeClient(c);
process.exit(0);
