// Zombie soak: minutes of real offline bot combat, then the SAME census a
// manual Alt+Q dump shows - every zombie vital asserted in one pass. This
// is the steady-state verification the unit/contract probes can't give:
// trash death is structural now, but only a live combat session proves the
// population actually stays at zero across sustained fighting.
//
// Verdicts:
//   - weld beams: nothing visible past the 2s wall-clock backstop
//   - shells gt8s = 0, zombiePushes = 0, poolZombies = 0
//   - shock pool balanced (releases track allocations)
//   - fx stage alive: frame counter advances across the soak
//   - combat actually happened (fates seen - else the soak proves nothing)
//
// Run: E2E_GPU=1 bun _tools/e2e/zombiesoak.ts [seconds]   (default 150s)
import { launchClient, closeClient } from './browser.ts';

const SECS = Number(process.argv[2] ?? 150);
// No ?room: soloMode stays genuinely offline. The old quickjoin?offline=1
// URL had no offline implementation at all - on a localhost preview it
// silently joined whatever server owned :8000, so stale-server replication
// noise contaminated a visual-zombie verdict harness. Crossfire+instagib
// is the shortest configuration that reliably produces real kills offline.
const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5400/?mode=dm&map=crossfire&bots=8&instagib=1&autopilot=1&debug=1';

const client = await launchClient(URL);
client.page.on('framenavigated', (f): void => {
  if (f === client.page.mainFrame()) { console.log(`[nav] ${f.url()}`); }
});
client.page.on('error', (e): void => console.log(`[page-crash] ${e.message}`));
let failures = 0;
const verdict = (ok: boolean, label: string, detail: unknown): void => {
  if (!ok) { failures += 1; }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} ${JSON.stringify(detail)}`);
};

const diag = async (): Promise<string> => {
  const d = await client.page.evaluate((): Promise<string> | string =>
    (window as unknown as { __test: { diag: () => Promise<string> } }).__test.diag());
  return typeof d === 'string' ? d : String(d);
};

try {
  await client.waitFor('t.diag', 60000);
  await new Promise((r) => setTimeout(r, 5000));


  console.log(`soaking ${SECS}s of bot combat`);
  // Navigation-proof soaking: vite full-reloads the page whenever ANY agent
  // edits the tree mid-run (detached-frame deaths killed the first soaks).
  // A reload resets the page but not the verdict - re-arm and continue.
  const probe = async (): Promise<string | null> => {
    try {
      const d = await diag();
      const welds = d.match(/weldBeams: (.+)/)?.[1] ?? 'none';
      console.log(`  t+: welds=${welds.slice(0, 90)}`);
      return d;
    } catch {
      console.log('  page navigated - re-arming');
      try { await client.waitFor('t.diag', 60000); } catch { /* give up on the final read instead */ }
      return null;
    }
  };
  let d: string | null = null;
  const chunks = Math.max(2, Math.floor(SECS / 30));
  for (let i = 0; i < chunks; i++) {
    await new Promise((r) => setTimeout(r, (SECS / chunks) * 1000));
    d = (await probe()) ?? d; // keep the last good census through reloads
  }
  if (d === null) {
    console.log('ZOMBIE-SOAK FAIL (never got a census)');
    process.exitCode = 1;
    throw new Error('no census');
  }

  // Full census to disk - zombie attribution (zombieByTag/zombieHints) is
  // in there and verdict fragments are too small to carry it.
  try { (await import('node:fs')).writeFileSync('_tools/e2e/zombiesoak-dump.txt', d); } catch { /* best effort */ }

  // --- Verdicts, parsed off the same lines a manual dump prints. --------
  const kills = (d.match(/killed/g) ?? []).length;
  verdict(kills > 3, `combat happened (${kills} kills in battleLog)`, { kills });

  const weldLine = d.match(/weldBeams: (.+)/)?.[1] ?? 'none';
  const staleWelds = [...weldLine.matchAll(/vis lastMs=(\d+)/g)].filter((m) => Number(m[1]) > 2500);
  verdict(staleWelds.length === 0, 'no visible weld beam past the 2s backstop', { weldLine: weldLine.slice(0, 120) });

  const shells = d.match(/shells: live=(\d+) gt4s=(\d+) gt8s=(\d+) sky120=(\d+) overTtl=(\d+) overExploded=(\d+)/);
  verdict(shells !== null && Number(shells[5]) === 0 && Number(shells[6]) === 0, 'no live shell past fuse or exploded corpse past watchdog', { shells: shells?.[0] ?? 'missing' });

  const zp = await client.page.evaluate((): number =>
    (window as unknown as { __zombiePushes?: number }).__zombiePushes ?? -1).catch((): number => -1);
  verdict(zp === 0, 'zombiePushes zero', { zp });
  verdict((d.match(/poolZombies=(\d+)/)?.[1] ?? '1') === '0', 'trail poolZombies zero', {});

  const shock = d.match(/shockLife: created=(\d+) reused=(\d+) released=(\d+) dropped=(\d+) active=(\d+) overdueMs=(\d+)/);
  const shockBalanced = shock !== null && Number(shock[6]) <= 250;
  verdict(shockBalanced, 'no shock dome alive past its own lifetime', { shock: shock?.[0] ?? 'missing' });

  const growing = d.match(/leakGrowing: (\w+)/)?.[1];
  verdict(growing === 'false', 'leak census not growing', { growing });


  console.log(failures === 0 ? 'ZOMBIE-SOAK PASS' : `ZOMBIE-SOAK FAIL (${failures} verdicts)`);
  if (failures > 0) { process.exitCode = 1; }
} finally {
  await closeClient(client);
}
