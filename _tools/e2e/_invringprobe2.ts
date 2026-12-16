/** probe2 - is hud.invRing bound? does a manual tickInvRing paint? */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=invringp2&bots=0&net=ws');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await sleep(800);
  const probe = await client.test<string>(`JSON.stringify({
    hudInTest: !!window.__test.hud,
    hudKeys: window.__test.hud ? 'yes' : 'no',
    invRingRef: window.__test.hud?.invRing ? 'BOUND' : (window.__test.hud ? 'MISSING-ON-HUD' : 'no hud handle'),
    statsHas: window.__test.hud?.stats ? 'stats-yes' : 'stats-no',
    hInvRing: window.__test.hud?.stats?.h?.invRing ? 'HOST-BOUND' : 'HOST-MISSING' })`);
  console.log('ref probe:', probe);
} finally { await closeClient(client); }
