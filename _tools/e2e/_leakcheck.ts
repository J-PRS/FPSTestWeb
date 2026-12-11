// Halo-leak hunt: autopilot soak offline, then cross-reference the
// indicator census against the live bot roster. A leak = indicator id
// with no live bot/remote OR writer-tick age in the seconds.
import { launchClient, closeClient } from './browser.ts';
const client = await launchClient('http://localhost:5400/?autopilot&autodump=4');
try {
  await client.waitFor('window.__test && window.__test.player && window.__test.player.pos', 30000);
  console.log('soaking 90s...');
  await new Promise((r) => setTimeout(r, 90000));
  const out = await client.page.evaluate(() => {
    try {
      const t = (window as any).__test;
      const dump = (window as any).__lastDump;
      const rows = dump?.rows ?? [];
      const indLines = rows.filter((l: string) => /^  \S+ age=|^indicators:/.test(l));
      // live roster: remotePlayers keys + bot ids
      const roster = [...t.world.remotePlayers.keys()];
      // parse census ids
      const entries = rows.filter((l: string) => /^  \S+ age=(\d+)ms/.test(l)).map((l: string) => {
        const m = /^  (\S+?)(?: \(hidden\))? age=(\d+)ms/.exec(l);
        return { id: m?.[1], age: Number(m?.[2]), hidden: l.includes('(hidden)') };
      });
      const stale = entries.filter((e) => e.age > 500);
      const rosterless = entries.filter((e) => !roster.includes(e.id) && !e.id.startsWith('deploy:') && !e.id.startsWith('flag:') && !e.id.startsWith('stand:') && !e.id.startsWith('node:'));
      return JSON.stringify({
        censusRows: entries.length,
        roster: roster.length,
        stale, rosterless,
        indLines: indLines.slice(0, 20),
      });
    } catch (e: any) { return 'ERR: ' + (e && e.message); }
  });
  console.log(out);
  await client.page.screenshot({ path: '_leakcheck.png' });
} finally { await closeClient(client); }
