/** _bowprobe.ts - longbow trail continuity check: autopilot pinned to the
 *  longbow in offline dm, screenshot burst across arrow flights. Verdict:
 *  the ribbon must grow continuously behind the arrow, never vanish-and-
 *  restart mid-flight. */
import { launchClient, closeClient } from './browser.ts';
import { mkdirSync } from 'node:fs';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
mkdirSync('C:/TEMP/_WEB/FPSWebTest/_scratch/bowprobe', { recursive: true });
const url = 'http://127.0.0.1:5500/?mode=dm&map=crossfire&bots=3&autopilot=1&pinweap=50&debug=1';
const client = await launchClient(url);
try {
  await client.waitFor(`t.player`, 30000);
  console.log('up - waiting for shots, capturing burst frames...');
  // capture frames continuously - arrows in flight appear in some of them
  for (let i = 0; i < 30; i++) {
    await sleep(400);
    await client.page.screenshot({ path: `C:/TEMP/_WEB/FPSWebTest/_scratch/bowprobe/f${String(i).padStart(2, '0')}.png` });
  }
  // ribbon census from the diag
  const diag = await client.page.evaluate(`window.__test.diag()`);
  const rows = String(diag).split('\n').filter((l) => /trail|ribbon|jumpcut|ribs/.test(l)).slice(0, 10);
  console.log('diag rows:', rows.join(' | '));
} finally {
  await closeClient(client);
}
console.log('done');
