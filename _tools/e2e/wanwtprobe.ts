// WYSIWYG census under faithful UDP loss: client rides WT through the
// lossy udpproxy (wanproxy rewrites /wthash). No CDP emulation - the
// proxies shape the wire. usage: bun _scratch/wanwtprobe.ts [secs]
import { launchClient, closeClient } from './browser.ts';

const SECS = Number(process.argv[2] ?? 120);
const c = await launchClient(`http://localhost:5500/?room=headhunt-1&autopilot=1&debug=1&server=127.0.0.1:${process.env.ISO_TARGET ?? '8100'}&net=${process.env.ISO_NET ?? 'wt'}`, {
});
c.page.on('error', (e) => console.log(`[page CRASH] ${String(e).slice(0, 200)}`));
c.page.browser().on('disconnected', () => console.log('[browser DISCONNECTED]'));
await c.waitFor('t.diag', 60000);
console.log(`soaking ${SECS}s through udpproxy (wt lane, 150ms+60jitter+1%loss)`);
// Mid-soak capture too: the page can die on lane-collapse recovery at
// the tail, and a single end-of-soak read loses the whole census with it.
let dump = '';
for (let elapsed = 10; elapsed <= SECS; elapsed += 10) {
  await new Promise((r) => setTimeout(r, 10000));
  try {
    const up = await fetch(`http://127.0.0.1:${process.env.ISO_SRV_PORT ?? '8000'}/metrics?key=devdemo`).then((r) => r.json() as Promise<{ uptimeS?: number }>).then((j) => j.uptimeS ?? -1).catch(() => -2);
    console.log(`[capture t${elapsed}s] serverUptimeS=${up}`);
    const d = await c.page.evaluate(async (): Promise<string> => {
      const t = (window as unknown as { __test: { diag: () => Promise<string> | string } }).__test;
      const x = await t.diag();
      return typeof x === 'string' ? x : String(x);
    });
    dump = d; // keep the freshest good read
  } catch (e) { console.log(`[capture t${elapsed}s] FAILED: ${String(e).slice(0, 200)}`); }
}
console.log('=== DIAG (freshest capture) ===');
console.log(dump || '(none - page died before first capture)');
try {
  const srv = await fetch(`http://127.0.0.1:${process.env.ISO_SRV_PORT ?? '8000'}/health`).then((r) => r.text());
  console.log('=== SERVER HEALTH ===');
  console.log(srv.slice(0, 3000));
} catch { /* server census optional */ }
await closeClient(c);
process.exit(0);
