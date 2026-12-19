/**
 * crashrepro.ts - WT teardown-overlap renderer-crash repro.
 *
 *   E2E_GPU=1 bun _tools/e2e/crashrepro.ts [--cycles 8]
 *
 * Three WT-era probe runs died with puppeteer "frame detached" - every
 * one near a WT session close+redial overlap (rotation at 285s, silent-
 * kill recovery, boot probe teardown), zero in the entire WS era. The
 * overlap shape in a loop: silent-kill the lane, let the watchdog drive
 * the reconnect (close+redial+worker-terminate all overlapping), repeat.
 * A crash convicts with per-cycle phase evidence; 8 clean cycles demote
 * the flake to rare-and-uncontrollable.
 */
import { launchClient, closeClient } from './browser.ts';
import { upStack } from './env.ts';

const arg = (name: string, dflt: string): string =>
  process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1]! : dflt;
const CYCLES = Number(arg('cycles', '8'));

const stack = await upStack();
const client = await launchClient(stack.clientUrl('&room=crashrepro&bots=2'));
let crashedAt = -1;
client.page.on('error', () => { crashedAt = crashedAt === -1 ? 0 : crashedAt; });

try {
  await client.waitFor(`t.networkManager && t.networkManager.isConnected()`, 30000);
  const id1 = await client.test<string>(`t.networkManager.localPlayerId`);
  console.log(`  in room as ${id1} - ${CYCLES} kill/reclaim cycles`);

  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    const t0 = Date.now();
    await client.test(`t.networkManager['ws']?.disconnect()`);
    await client.waitFor(`!t.networkManager.isConnected()`, 30000);
    await client.waitFor(
      `t.networkManager.isConnected() && t.networkManager.localPlayerId === '${id1}'`,
      45000,
    );
    console.log(`  cycle ${cycle}/${CYCLES}: reclaimed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    // No settle pause - the next kill lands inside the recovery window
    // deliberately, maximal overlap pressure.
  }
  console.log(`\n  SURVIVED ${CYCLES} cycles - flake demoted (rare, not deterministic)`);
} catch (error) {
  console.log(`\n  CRASH/FAIL mid-loop: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
  console.log('  frame-detached here convicts the WT close+redial overlap path');
} finally {
  try { await closeClient(client); } catch { /* already dead */ }
  stack.down();
}
