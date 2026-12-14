// Zombie storm probe - the ownership-stress path zombiesoak can't hit:
// a server kill+restart MID-COMBAT forces the client's reconnect ->
// gameState -> dropVolatileWorldFx mass-dispose with shells in flight,
// then combat resumes. The census after the storm is the verdict: the
// purge generation must not leak zombie pushes, and post-storm combat
// must stay clean. This is the online birth window the field dump came
// from (wt lane death -> backoff -> frozen mid-air generation).
//
// Run: E2E_GPU=1 bun _tools/e2e/zstorm.ts   (spawns its own :8003 server)
import { launchClient, closeClient } from './browser.ts';
import { execSync, spawn } from 'node:child_process';

const PORT = '8003';
const URL = `http://localhost:5500/quickjoin?server=127.0.0.1:${PORT}&bots=8&autopilot=1&debug=1`;

const serverPid = (): number | null => {
  try {
    const out = execSync('netstat -ano').toString();
    for (const line of out.split('\n')) {
      if (line.includes(`:${PORT}`) && line.includes('LISTENING')) {
        const pid = Number(line.trim().split(/\s+/).pop());
        if (pid > 0) {return pid;}
      }
    }
  } catch { /* fallthrough */ }
  return null;
};
const spawnServer = (): void => {
  // Server output to a log, never 'ignore' - a bind-crash on respawn
  // (the killed server's sockets lingering) is invisible otherwise, and
  // "the client never reconnected" misreads as a client bug.
  const out = (await_import_fs()).openSync('_tools/devin_scratch/zstorm-server.log', 'a');
  spawn('bun', ['src/server.ts'], {
    cwd: 'C:/TEMP/_WEB/FPSWebTest/server_bun',
    env: { ...process.env, FPS_PORT: PORT },
    stdio: ['ignore', out, out], detached: true,
  }).unref();
};
// Static import hoisting workaround - the probe is otherwise top-level-await.
import { openSync as _openSync } from 'node:fs';
function await_import_fs(): { openSync: typeof _openSync } {
  return { openSync: _openSync };
}

const waitServerUp = async (secs: number): Promise<boolean> => {
  for (let i = 0; i < secs * 2; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) {return true;}
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
};
const killServer = (): void => {
  const pid = serverPid();
  if (pid) { try { execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' }); } catch { /* best effort */ } }
};

let failures = 0;
const verdict = (ok: boolean, label: string, detail: unknown): void => {
  if (!ok) { failures += 1; }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} ${JSON.stringify(detail)}`);
};

killServer(); // clean slate - a ghost from a prior run would serve stale code
spawnServer();
if (!(await waitServerUp(15))) {
  console.log('initial server never came up - aborting');
  process.exitCode = 1;
  throw new Error('server bind failed');
}
console.log('server up');

const client = await launchClient(URL);
client.page.on('error', (e): void => console.log(`[page-crash] ${e.message}`));

const diag = async (): Promise<string> => {
  const d = await client.page.evaluate((): Promise<string> | string =>
    (window as unknown as { __test: { diag: () => Promise<string> } }).__test.diag());
  return typeof d === 'string' ? d : String(d);
};

try {
  await client.waitFor('t.diag', 60000);
  await client.waitFor('t.networkManager.isConnected()', 30000).catch((): void => console.log('warn: connect slow'));
  await new Promise((r) => setTimeout(r, 5000));

  console.log('phase 1: 30s wire combat pre-storm');
  await new Promise((r) => setTimeout(r, 30_000));
  const zpPre = await client.page.evaluate((): number =>
    (window as unknown as { __zombiePushes?: number }).__zombiePushes ?? -1).catch((): number => -1);
  console.log(`  pre-storm zombiePushes=${zpPre}`);

  console.log('STORM: killing server mid-combat');
  killServer();
  await new Promise((r) => setTimeout(r, 2500));
  spawnServer();
  // Bind retry: the killed server's UDP/TCP sockets can linger past the
  // respawn - one crashed spawn must not silently void the whole probe.
  let up = await waitServerUp(10);
  if (!up) {
    console.log('respawn bind failed - retrying once');
    spawnServer();
    up = await waitServerUp(10);
  }
  verdict(up, 'server respawned and healthy', {});
  console.log('server respawned - 35s recovery + combat');
  await new Promise((r) => setTimeout(r, 35_000));

  // The rejoin NAVIGATES the page (fresh boot) - every pre-storm eval
  // context is dead and __test only repopulates after the new boot.
  // Re-arm before any verdict eval or the probe misreads a healthy
  // reconnect as total failure (zstorm2: live post-storm gameState +
  // combat in the console while every eval failed).
  await client.waitFor('t.diag', 60000).catch((): void => console.log('warn: diag re-arm slow'));
  // Reconnect verdict: poll - the flap-damper backs off, one shot is racy.
  let reconnected = false;
  for (let i = 0; i < 20 && !reconnected; i++) {
    reconnected = await client.page.evaluate((): boolean =>
      Boolean((window as unknown as { __test?: { networkManager?: { isConnected(): boolean } } }).__test?.networkManager?.isConnected())).catch((): boolean => false);
    if (!reconnected) {await new Promise((r) => setTimeout(r, 1500));}
  }
  verdict(reconnected, 'client reconnected after the storm', {});

  // Freeze-window reaps are the reaper doing its designed job on
  // storm-orphaned ribbons (the alternative is lit streaks frozen
  // mid-air for the whole disconnect). The conviction signal is the
  // DELTA across steady post-storm combat, not the cumulative count.
  const dPre2 = await diag().catch((): string => '');
  const reapedPre2 = Number(dPre2.match(/reapedStale[=:] (\d+)/)?.[1] ?? -1);
  console.log(`phase 2: 30s post-storm combat (reaped baseline ${reapedPre2})`);
  await new Promise((r) => setTimeout(r, 30_000));

  const d = await diag().catch((): string => '');
  try { (await import('node:fs')).writeFileSync('_tools/e2e/zstorm-dump.txt', d); } catch { /* best effort */ }
  verdict(d.length > 1000, 'post-storm census captured', { len: d.length });

  // Census text is the primary evidence - it prints zeros explicitly.
  // The eval getter installs via dynamic import and races page state;
  // treat eval -1 as unread, not as a count.
  const zpEval = await client.page.evaluate((): number =>
    (window as unknown as { __zombiePushes?: number }).__zombiePushes ?? -1).catch((): number => -1);
  const zpCensus = Number(d.match(/zombiePushes: (\d+)/)?.[1] ?? -1);
  const zp = zpCensus >= 0 ? zpCensus : zpEval;
  verdict(zp === 0, 'zombiePushes zero after the storm', { zp, zpCensus, zpEval });
  verdict((d.match(/poolZombies=(\d+)/)?.[1] ?? '1') === '0', 'trail poolZombies zero after the storm', {});

  const reapedEnd = Number(d.match(/reapedStale[=:] (\d+)/)?.[1] ?? -1);
  const reapedDelta = reapedPre2 >= 0 && reapedEnd >= 0 ? reapedEnd - reapedPre2 : -1;
  verdict(reapedDelta === 0, 'no stale ribbon reaps in steady post-storm combat', { reapedDelta, reapedPre2, reapedEnd });

  const weldLine = d.match(/weldBeams: (.+)/)?.[1] ?? 'none';
  const staleWelds = [...weldLine.matchAll(/vis lastMs=(\d+)/g)].filter((m) => Number(m[1]) > 2500);
  verdict(staleWelds.length === 0, 'no visible weld beam past the 2s backstop', { weldLine: weldLine.slice(0, 120) });

  const shells = d.match(/shells: live=(\d+) gt4s=(\d+) gt8s=(\d+)/);
  verdict(shells !== null && Number(shells[3]) === 0, 'no shell alive past 8s post-storm', { shells: shells?.[0] ?? 'missing' });

  const kills = (d.match(/killed/g) ?? []).length;
  verdict(kills > 3, `combat happened across the storm (${kills} kills)`, { kills });

  console.log(failures === 0 ? 'ZSTORM PASS' : `ZSTORM FAIL (${failures} verdicts)`);
  if (failures > 0) { process.exitCode = 1; }
} finally {
  await closeClient(client);
  killServer();
}
