/** _progprobe.ts - post-veil compile forensics: join a live bot match off
 *  the 5500 dist, poll window.__postVeilProgs (full cache keys + timestamps
 *  of every post-veil compile), print what compiled when. Fingerprinting
 *  the keys against material families happens offline. */
import { launchClient, closeClient } from './browser.ts';

const c = await launchClient(`http://localhost:5500/?room=progprobe&bots=8&map=rimrock&mode=headhunt&autopilot=1`);
// veil drop + combat warm-up
await new Promise((r) => setTimeout(r, 30000));
const seen = new Set<string>();
for (let i = 0; i < 30; i += 1) {
  const rows = await c.page.evaluate((): { at: number; key: string }[] => {
    const w = window as unknown as { __postVeilProgs?: { at: number; key: string }[] };
    return w.__postVeilProgs ?? [];
  }).catch((): { at: number; key: string }[] => []);
  for (const r of rows ?? []) {
    const sig = `${r.at}|${r.key.slice(0, 80)}`;
    if (seen.has(sig)) {continue;}
    seen.add(sig);
    console.log(`compile @${r.at}s key=${r.key.slice(0, 200)}`);
  }
  await new Promise((r) => setTimeout(r, 2000));
}
console.log(`total unique compiles: ${seen.size}`);
await closeClient(c);
process.exit(0);
