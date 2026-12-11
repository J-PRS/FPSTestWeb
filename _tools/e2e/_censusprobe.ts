/** _censusprobe.ts - frozen-species conviction: join headhunt-1, take two
 *  scene censuses ~8s apart, report objects present in both at identical
 *  positions grouped by species chain. Live effects complete in seconds,
 *  so survivors at identical positions are the frozen class. */
import { launchClient, closeClient } from './browser.ts';

interface Row { t: string; chain: string; pos: string; verts: number; vis: boolean }

const c = await launchClient(`http://localhost:5500/?room=headhunt-1&autopilot=1`);
await new Promise((r) => setTimeout(r, 20000));
const census = async (): Promise<Row[]> => (await c.page.evaluate((): Row[] => {
  const w = window as unknown as { __sceneCensus?: () => Row[] };
  return w.__sceneCensus?.() ?? [];
}).catch((): Row[] => [])) as Row[];

const a = await census();
await new Promise((r) => setTimeout(r, 8000));
const b = await census();
await c.page.screenshot({ path: `C:/TEMP/_WEB/FPSWebTest/_tools/e2e/_census.png` });

const key = (r: Row): string => `${r.t}|${r.chain}|${r.pos}`;
const aByKey = new Map(a.map((r) => [key(r), r]));
let frozen = 0;
const bySpecies = new Map<string, { n: number; sample: string }>();
for (const r of b) {
  if (!r.vis) {continue;}
  const prev = aByKey.get(key(r));
  if (!prev) {continue;}
  frozen += 1;
  const sp = r.chain || '(anon)';
  const cur = bySpecies.get(sp) ?? { n: 0, sample: r.pos };
  cur.n += 1;
  bySpecies.set(sp, cur);
}
console.log(`census sizes: ${a.length} -> ${b.length}, identical-survivors: ${frozen}`);
const sorted = [...bySpecies.entries()].sort((x, y) => y[1].n - x[1].n);
for (const [sp, info] of sorted.slice(0, 20)) {console.log(`frozen? ${info.n}x ${sp} @${info.sample}`);}
await closeClient(c);
process.exit(0);
