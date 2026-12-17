/** _invthrow.ts - the user's test, verbatim: headless client on localhost,
 *  throw the invstation, stand where it lands, does it ACTIVATE?
 *  Real input path (deploy()), real ballistic pod, no teleports onto the
 *  plate - the body stays wherever the throw+physics put it. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const client = await launchClient('http://127.0.0.1:5500/?debug&room=headhunt-1&mode=headhunt&map=rimrock&bots=0');
try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.waitFor(`t.networkManager.lastTickSeq >= 0`, 20000);
  await sleep(2000);

  // Setup: pack the invstation, full belt, stand still on open ground,
  // aim dead level so the pod lands a few meters ahead.
  const prep = await client.test<string>(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation';
    p.beltCharges = 10;
    p.vel.set(0, 0, 0);
    p.pitch = -1.2; // slightly down - 'at your feet' throw
    p.yaw = 0;
    return JSON.stringify({ pos: p.pos.toArray().map((v) => +v.toFixed(1)), belt: p.beltCharges, pack: p.packItem });
  })()`);
  console.log('pre-throw:', prep);

  // The real keypress path.
  await client.test<string>(`(() => { window.__test.entities.deployables.deploy(); return 'thrown'; })()`);
  console.log('deploy() called - pod wind-up + ballistic flight...');

  // Watch: pod -> seat -> magnet grab -> channel. Sample every 400ms x 30.
  for (let i = 0; i < 30; i += 1) {
    await sleep(400);
    const s = await client.test<string>(`(() => {
      const p = window.__test.player;
      const dep = window.__test.entities.deployables;
      const st = dep.items.find((it) => it.kind === "invstation");
      return JSON.stringify({
        t: +(performance.now() / 1000).toFixed(1),
        pos: p.pos.toArray().map((v) => +v.toFixed(2)),
        frozen: Boolean(p.frozenUntil && p.frozenUntil > performance.now()),
        inv: st ? { seated: Boolean(st.v && st.v.seated), channel: (st.v && (st.v.channelT ?? st.v.channel)) ?? null, pos: st.pos ? [st.pos.x, st.pos.y, st.pos.z].map().map((v) => +v.toFixed(1)) : null } : null,
        items: dep.items.filter((it) => it.kind === 'invstation').length,
        pods: dep.pods?.length ?? -1,
      });
    })()`);
    console.log('sample:', s);
    const parsed = JSON.parse(s);
    if (parsed.inv?.channel > 0) { /* keep watching to completion */ }
  }
} finally {
  await closeClient(client);
}
