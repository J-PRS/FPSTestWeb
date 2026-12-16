/**
 * _invsecond.ts - the user's exact repro, minimal and clean:
 * throw one invstation, let it seat + ack, throw a second. No warps.
 * Measures every gate input plus console errors around the second press.
 *
 *   E2E_GPU=1 bun _tools/e2e/_invsecond.ts
 */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5500/?debug&room=invsec&bots=0&mode=headhunt&map=rimrock&net=ws';
const client = await launchClient(url);

// Surface page errors - a silent throw inside deploy() is the suspect.
client.page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
client.page.on('console', (m) => {
  if (m.type() === 'error') {console.log('[console.error]', m.text().slice(0, 300));}
});

const state = `(() => {
  const p = window.__test.player;
  const dep = window.__test.entities.deployables;
  return JSON.stringify({
    belt: p.beltCharges, lock: +p.throwLockT.toFixed(2), pack: p.packItem,
    pods: (dep.pods ?? []).map((x) => ({ k: x.kind, landed: x.landed })),
    items: (dep.items ?? []).map((i) => ({ k: i.kind, dead: i.dead, sid: i.serverId ?? null })),
  });
})()`;

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  console.log('connected. throw 1...');
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation'; p.beltCharges = 10; p.pitch = -0.55;
    window.__test.entities.deployables.deploy();
  })()`);
  await sleep(2500);
  console.log('after throw1:', await client.test<string>(state));
  await sleep(4000); // ack settles, grace passes
  console.log('after ack window:', await client.test<string>(state));

  console.log('throw 2...');
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.pitch = -0.55;
    window.__test.entities.deployables.deploy();
  })()`);
  await sleep(600);
  console.log('t+0.6 after throw2:', await client.test<string>(state));
  await sleep(2000);
  console.log('t+2.6 after throw2:', await client.test<string>(state));
} finally {
  await closeClient(client);
}
