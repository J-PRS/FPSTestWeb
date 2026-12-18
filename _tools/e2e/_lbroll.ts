/** _lbroll.ts - drive the longbow loose manually and capture the roll. */
import { launchClient, closeClient } from './browser.ts';
import { mkdirSync } from 'node:fs';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
mkdirSync('C:/TEMP/_WEB/FPSWebTest/_scratch/lbroll', { recursive: true });
const url = 'http://127.0.0.1:5400/?debug&offline&bots=0&mode=dm&map=crossfire&autopilot=1&pinweap=29';
const client = await launchClient(url);
const ev = (js: string) => client.page.evaluate(js).catch((e) => 'ERR ' + String(e).slice(0, 150));
try {
  await client.waitFor(`window.__test && window.__test.player && window.__botpilot`, 40000);
  await sleep(6000);
  await ev(`window.__botpilot.stop(); 1`);
  await sleep(300);
  console.log('pre :', await ev(`JSON.stringify({wid: window.__test.player.armory.currentWid, l0: window.__test.player.armory.h.loadout?.[0]})`));
  await ev(`window.__test.player.armory.setLoadoutSlot(0, 29); window.__test.player.armory.selectSlot(0); 1`);
  await sleep(600);
  console.log('post:', await ev(`JSON.stringify({wid: window.__test.player.armory.currentWid, type: window.__test.viewModel.activeWeapon && window.__test.viewModel.activeWeapon.type})`));
  await ev(`Object.assign(window.__test.player.input, {mouseHeld: false, needsRelease: false, firePending: false}); 1`);
  await sleep(1200); // let weaponDrawT expire - the raise gates the bank
  // the input layer re-derives mouseHeld from real mouse state every
  // frame - a one-shot write is stomped, so force it per frame instead
  await ev(`window.__hold = setInterval(() => { const i = window.__test.player.input; i.mouseHeld = true; i.firePending = true; }, 8); 1`);
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    const ch = await ev(`window.__test.viewModel.bowCharge`);
    if (i % 10 === 0) console.log('charge poll', i, ch);
    if (Number(ch) >= 0.98) { console.log('FULL DRAW'); break; }
  }
  await client.page.screenshot({ path: 'C:/TEMP/_WEB/FPSWebTest/_scratch/lbroll/drawn.png' });
  await ev(`clearInterval(window.__hold); window.__test.player.input.mouseHeld = false; 1`);
  console.log('loosed');
  let shots = 0;
  for (let i = 0; i < 300 && shots < 5; i++) {
    await sleep(18);
    const raw = await ev(`JSON.stringify({t: window.__test.viewModel.lbSnapT, sway: window.__test.viewModel.lbSway})`);
    const s = JSON.parse(String(raw));
    if (s.t > 0.005 && s.t < 0.65) {
      if (i % 5 === 0) console.log(`snapT=${Number(s.t).toFixed(3)} sway=${Number(s.sway).toFixed(4)}`);
      if ((s.t > 0.04 && s.t < 0.14 && shots < 2) || (s.t > 0.2 && s.t < 0.45 && shots >= 2)) {
        await client.page.screenshot({ path: `C:/TEMP/_WEB/FPSWebTest/_scratch/lbroll/roll_${shots}_t${Math.round(s.t * 1000)}.png` });
        shots++;
      }
    } else if (s.t === 0 && shots > 0) break;
  }
  await client.page.screenshot({ path: 'C:/TEMP/_WEB/FPSWebTest/_scratch/lbroll/settled.png' });
  console.log('done, shots:', shots);
} finally { await closeClient(client); }
