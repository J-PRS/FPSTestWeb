/**
 * _smoketp.ts - third-person own-body cloak: smoke grant vs energy toggle.
 * Same setup as _cloakxray.ts, one shot per cloak source.
 *
 *   E2E_GPU=1 bun _tools/e2e/_smoketp.ts
 */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5460/?mode=headhunt&map=rimrock&bots=0';
const client = await launchClient(url);

try {
  await client.waitFor(`t.player && t.player.model && t.player.model.object3D`, 40000);
  await sleep(1500);
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.thirdPerson = true;
    p.vel.set(0, 0, 0);
  })()`);

  // Toggle first on a fresh page, then smoke: isolates build order from the visual path.
  await client.page.evaluate('window.__test.player.status.setCloaked(true)');
  await sleep(1500);
  await client.page.screenshot({ path: '_scratch/tp-toggle-first.png' });
  console.log('shot: tp-toggle-first');

  await client.page.evaluate('window.__test.player.status.setCloaked(false)');
  await sleep(800);
  await client.page.evaluate('window.__test.player.status.setSmokeCloaked(true)');
  await sleep(1500);
  await client.page.screenshot({ path: '_scratch/tp-smoke-after.png' });
  console.log('shot: tp-smoke-after');
} finally {
  await closeClient(client);
}
console.log('done');
process.exit(0);
