/** probe3 - monkeypatch tickInvRing: is it ever called? what does it compute? */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=invringp3&bots=0&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(800);
  await client.page.evaluate(`(() => {
    const st = window.__test.hud.stats;
    window.__ringCalls = [];
    window.__ringErr = '';
    const orig = st.tickInvRing;
    if (typeof orig !== 'function') { window.__ringErr = 'NO METHOD: ' + typeof orig; return; }
    st.tickInvRing = function(p) {
      try {
        const frac = p.stationChannelFrac;
        if (window.__ringCalls.length < 400) {window.__ringCalls.push(Math.round(frac * 100) / 100);}
        return orig.call(this, p);
      } catch (e) { window.__ringErr = String(e); }
    };
    window.__patchOk = true;
  })()`);
  const patch = await client.test<string>(`JSON.stringify({ ok: !!window.__patchOk, err: window.__ringErr })`);
  console.log('patch:', patch);
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.stationFreeze({ x: p.pos.x, y: p.pos.y, z: p.pos.z }, 5);
  })()`);
  await sleep(1500);
  const res = await client.test<string>(`JSON.stringify({
    calls: window.__ringCalls.length,
    sample: window.__ringCalls.slice(0, 5),
    midSample: window.__ringCalls.slice(40, 46),
    err: window.__ringErr,
    w: document.getElementById('inv-ring')?.style.width ?? 'n/a',
    samePlayer: (() => { return 'n/a'; })() })`);
  console.log('runtime:', res);
} finally { await closeClient(client); }
