// Scratch: offline botmatch soak - capture page errors with full stacks.
// The sentry-ribbon orphan hunt: a throwing item update freezes every
// downstream deployable tick incl. rockets (ribbons orphan count=1).
import { launchClient, closeClient } from './browser.ts';
const client = await launchClient('http://localhost:5500/?room=crashprobe&bots=8&autopilot=1');
const errors: string[] = [];
client.page.on('pageerror', (e) => { errors.push(String(e.stack ?? e.message).slice(0, 500)); });
client.page.on('console', (m) => { if (m.type() === 'error') {errors.push('console: ' + m.text().slice(0, 300));} });
try {
  await client.waitFor('window.__test && window.__test.player && window.__test.player.pos', 30000);
  // soak 75s of autopilot botmatch - turrets/stations/mines get planted
  await new Promise((r) => setTimeout(r, 75000));
  const census = await client.page.evaluate(() => {
    const t = (window as any).__test;
    return JSON.stringify({ ribbons: (window as any).__ribbonOrphans?.() ?? 'n/a' });
  }).catch(() => 'evalfail');
  console.log('ERRORS:', errors.length);
  const uniq = new Map<string, number>();
  for (const e of errors) { const k = e.slice(0, 200); uniq.set(k, (uniq.get(k) ?? 0) + 1); }
  for (const [k, n] of uniq) { console.log(`x${n}: ${k}`); }
  console.log('census:', census);
} finally { await closeClient(client); }
