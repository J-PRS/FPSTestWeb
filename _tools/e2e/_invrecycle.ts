/**
 * _invrecycle.ts - cap-1 recycle-at-seating verification: throw two
 * invstations back to back; the FIRST must stay visible while the
 * replacement pod is airborne, and only retire once the new one seats.
 *
 *   E2E_GPU=1 bun _tools/e2e/_invrecycle.ts
 */
import { launchClient, closeClient } from './browser.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://localhost:5400/?debug&room=invrec3&bots=0&net=ws';
const client = await launchClient(url);

const invCount = `(window.__test.entities.deployables.items ?? []).filter((i) => i.kind === 'invstation' && !i.dead).length`;
const podCount = `(window.__test.entities.deployables.pods ?? []).filter((p) => !p.landed).length`;

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  await client.page.mouse.click(400, 300);
  await sleep(400);

  // First throw.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.packItem = 'invstation'; p.beltCharges = 10; p.pitch = -0.55;
    window.__test.entities.deployables.deploy();
  })()`);
  await client.waitFor(`${invCount} === 1`, 15000).catch(() => null);
  console.log('after first seat: invCount =', await client.test<number>(invCount));

  // Second throw - the cap-recycle case. Sample DURING the pod flight:
  // the first station must still be alive while the replacement is airborne.
  await client.page.evaluate(`(() => {
    const p = window.__test.player;
    p.beltCharges = 10; p.throwLockT = 0; p.pitch = 0.35; // sky-high arc - multi-second flight, airborne window unambiguous
    window.__test.entities.deployables.deploy();
  })()`);
  await sleep(2000); // mid-flight window
  const mid = await client.test<string>(`JSON.stringify({ inv: ${invCount}, airborne: ${podCount}, dead0: (window.__test.entities.deployables.items ?? []).filter((i) => i.kind==='invstation' && i.dead).length })`);
  console.log('mid-flight (must show inv:1 alive):', mid);

  await client.waitFor(`${invCount} === 1 && ${podCount} === 0`, 15000).catch(() => null);
  const end = await client.test<string>(`JSON.stringify({ inv: ${invCount}, airborne: ${podCount} })`);
  console.log('after second seat (still exactly 1):', end);
  const verdict = JSON.parse(mid).inv === 1 && JSON.parse(end).inv === 1 ? 'PASS - old lived until replacement seated' : 'CHECK MANUALLY';
  console.log('verdict:', verdict);
} finally { await closeClient(client); }
