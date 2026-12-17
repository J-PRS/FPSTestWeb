/** _bowwatch.ts - track per-slot ribbon count history; a reset is count crashing. */
import { launchClient, closeClient } from './browser.ts';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const url = 'http://127.0.0.1:5500/?debug&offline&bots=6&mode=dm&map=crossfire&autopilot=1&pinweap=50';
const client = await launchClient(url);
try {
  await client.waitFor(`window.__trailDump`, 30000);
  console.log('sampling ribbons...');
  const hist = new Map<number, { count: number; time: number; starved: number; pushed: number; tag: string }[]>();
  const events: string[] = [];
  for (let i = 0; i < 90; i++) {
    await sleep(100);
    const raw = await client.page.evaluate(`JSON.stringify((window.__trailDump().ribbons ?? []).filter(r => /longbow/i.test(r.tag)))`).catch(() => '[]');
    let rows: Record<string, unknown>[] = [];
    try { rows = JSON.parse(String(raw)) as Record<string, unknown>[]; } catch { rows = []; }
    const seen = new Set<number>();
    for (const r of rows) {
      const slot = Number(r.slot);
      seen.add(slot);
      const h = hist.get(slot) ?? [];
      const snap = { count: Number(r.count), time: Number(r.time), starved: Number(r.starved), pushed: Number(r.pushed), tag: String(r.tag) };
      const last = h[h.length - 1];
      if (last && snap.time > last.time && snap.count < last.count - 4) {
        events.push(`slot${slot} COUNT-CRASH ${last.count}->${snap.count} time ${last.time}->${snap.time} starved=${snap.starved} pushed=${snap.pushed}`);
      }
      if (last && snap.starved > last.starved) {
        events.push(`slot${slot} STARVED++ ${last.starved}->${snap.starved} count=${snap.count}`);
      }
      h.push(snap);
      hist.set(slot, h);
    }
    if (i % 30 === 0) {console.log(`i=${i} slots=${hist.size} events=${events.length}`);}
  }
  console.log('--- events:', events.length);
  for (const e of events.slice(0, 20)) {console.log(e);}
  // print count history of the richest slot
  const richest = [...hist.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  if (richest) {
    console.log(`--- slot${richest[0]} history (time,count):`);
    console.log(richest[1].map((s) => `${s.time.toFixed(1)}:${s.count}`).join(' '));
  }
} finally {
  await closeClient(client);
}
