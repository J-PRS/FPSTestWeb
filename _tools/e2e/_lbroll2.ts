/** Force the loose-roll pose directly on the viewmodel - validates the
 *  sway-to-rotation pipeline without depending on input plumbing. */
import { launchClient, closeClient } from './browser.ts';
import { mkdirSync } from 'node:fs';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
mkdirSync('C:/TEMP/_WEB/FPSWebTest/_scratch/lbroll', { recursive: true });
const url = 'http://127.0.0.1:5400/?debug&offline&bots=0&mode=dm&map=crossfire&autopilot=1&pinweap=29';
const client = await launchClient(url);
const ev = (js: string) => client.page.evaluate(js).catch((e) => 'ERR ' + String(e).slice(0, 150));
try {
  await client.waitFor(`window.__test && window.__test.viewModel`, 40000);
  await sleep(5000);
  // freeze the pilot rather than stopping - nobody touches inputs either way
  await ev(`window.__botpilot && window.__botpilot.stop && window.__botpilot.stop(); 1`);
  // raise the bow pose manually: fake a held charge so the pose stays up
  await ev(`window.__test.viewModel.lbHold = 999; window.__test.viewModel.lbRaise = 1; 1`);
  await sleep(400);
  await client.page.screenshot({ path: 'C:/TEMP/_WEB/FPSWebTest/_scratch/lbroll/before.png' });
  // trigger the roll and chase it: keep re-pinning snapT upward only via natural ticking
  await ev(`window.__test.viewModel.lbSnapT = 0.001; window.__test.viewModel.lbSnapAmp = 1; 1`);
  const t0 = Date.now();
  for (let i = 0; i < 14; i++) {
    await sleep(45);
    const raw = await ev(`JSON.stringify({t: window.__test.viewModel.lbSnapT, sway: window.__test.viewModel.lbSway, rx: window.__test.viewModel.group.rotation.x})`);
    console.log(`${Date.now() - t0}ms wall:`, raw);
    if (i === 2 || i === 4 || i === 7) {
      await client.page.screenshot({ path: `C:/TEMP/_WEB/FPSWebTest/_scratch/lbroll/roll_f${i}.png` });
    }
  }
  await client.page.screenshot({ path: 'C:/TEMP/_WEB/FPSWebTest/_scratch/lbroll/after.png' });
} finally { await closeClient(client); }
console.log('done');
