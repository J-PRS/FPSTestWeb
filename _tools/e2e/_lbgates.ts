import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5400/?debug&offline&bots=0&mode=dm&map=crossfire&autopilot=1&pinweap=29';
const client = await launchClient(url);
const ev = (js: string) => client.page.evaluate(js).catch((e) => 'ERR ' + String(e).slice(0, 150));
try {
  await client.waitFor(`window.__test && window.__test.player && window.__botpilot`, 40000);
  await sleep(6000);
  await ev(`window.__botpilot.stop(); 1`);
  await ev(`Object.assign(window.__test.player.input, {mouseHeld: false, needsRelease: false, firePending: false}); 1`);
  await sleep(1200);
  await ev(`window.__hold = setInterval(() => { const i = window.__test.player.input; i.mouseHeld = true; i.firePending = true; }, 8); 1`);
  await sleep(1500);
  console.log(await ev(`JSON.stringify({
    mh: window.__test.player.input.mouseHeld,
    nr: window.__test.player.input.needsRelease,
    drawWid: window.__test.player.bowDrawWid,
    fireTimer: window.__test.player.fireTimer,
    weaponDrawT: window.__test.player.weaponDrawT,
    throwLockT: window.__test.player.throwLockT,
    dead: window.__test.player.isDead,
    wi: window.__test.player.weaponIndex,
    lw: window.__test.player.loadout?.[window.__test.player.weaponIndex],
    curWid: window.__test.player.armory.currentWid,
    paused: window.__test.player.paused,
    spec: window.__test.player.spectating,
  }, null, 1)`));
} finally { await closeClient(client); }
console.log('done');
