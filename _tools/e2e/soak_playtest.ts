// soak_playtest.ts - the exemplar graded playtest: joins a bot match,
// wanders+fights for 90s under synthesized input, samples fps/positions,
// emits the standard report (report.json + report.md + verdict).
// Run: npx tsx _tools/e2e/soak_playtest.ts [seconds]
import { launchClient, closeClient } from './browser.ts';
import { PlaytestReport } from './report.ts';
import { mkdirSync } from 'node:fs';

const DURATION_S = Number(process.argv[2] ?? 90);
const URL = process.env.SOAK_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = `C:/TEMP/_WEB/playtests/soak_${stamp}`;
mkdirSync(outDir, { recursive: true });

const rep = new PlaytestReport('combat-soak');
const client = await launchClient(URL);
rep.watchPage(client.page);

try {
  await client.page.waitForFunction('window.__test && window.__test.player', { timeout: 120000 });
  rep.mark('joined');
  rep.setInputActing(true);

  const keys = ['w', 'a', 'w', 'd'];
  let ki = 0;
  const endAt = Date.now() + DURATION_S * 1000;
  let lastShot = 0;
  while (Date.now() < endAt) {
    // Wander: rotate movement keys, wiggle the view, fire at intervals -
    // the cheapest input fuzz that exercises movement/render/combat paths.
    const key = keys[ki++ % keys.length];
    await client.page.keyboard.down(key);
    await new Promise((r) => setTimeout(r, 900));
    await client.page.keyboard.up(key);
    if (Date.now() - lastShot > 2500) {
      lastShot = Date.now();
      await client.page.mouse.click(512, 384).catch((): void => {});
    }
    // Sample fps + position through the test hook.
    try {
      const s = await client.page.evaluate(`(() => {
        const t = window.__test;
        if (!t || !t.player) { return null; }
        const p = t.player.position ?? t.player.pos ?? {};
        return { x: p.x ?? 0, z: p.z ?? 0, fps: t.fps ?? t.perf?.fps ?? 0 };
      })()`);
      if (s) {
        rep.notePos(s.x, s.z);
        if (s.fps) {rep.noteFps(s.fps);}
      }
    } catch { /* eval race during reloads - pulse continues */ }
    rep.checkPulse();
  }
  rep.mark('soak-complete');
} catch (e) {
  rep.mark(`run-incomplete: ${String(e).slice(0, 120)}`);
} finally {
  rep.setInputActing(false);
  const shot = `${outDir}/final.png`;
  try { await client.page.screenshot({ path: shot }); } catch { /* shot best-effort */ }
  const { verdict, json } = rep.finish(outDir, { url: URL, durationTargetS: DURATION_S });
  console.log(`verdict: ${verdict} - ${json}`);
  await closeClient(client);
}
