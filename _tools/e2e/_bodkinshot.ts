import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5400/?offline&bots=0&mode=dm&map=rimrock';
const client = await launchClient(url);
try {
  await client.waitFor(`t.player && t.player.pos`, 30000);
  await sleep(4000);
  await client.page.evaluate(`document.querySelector('canvas').click()`);
  await sleep(500);
  // Force-equip the longbow (wid 50) into the active slot and re-arm the vm
  const eq = await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.loadout[0] = 29;
    p.weaponIndex = 0;
    p.armory.emitWeaponSwitch(29);
    return 'eq';
  })()`);
  await sleep(900);
  await client.page.evaluate(`(() => { const p = window.__test.player; p.pitch = 0.12; })()`);
  await sleep(500);
  await client.page.screenshot({ path: '_scratch/bodkin_rest.png' });
  await client.page.evaluate(`document.dispatchEvent(new MouseEvent('mousedown', { button: 0 }))`);
  await sleep(1500);
  await client.page.screenshot({ path: '_scratch/bodkin_draw.png' });
  await client.page.evaluate(`document.dispatchEvent(new MouseEvent('mouseup', { button: 0 }))`);
  console.log('shots written');
} finally {
  await closeClient(client);
}
