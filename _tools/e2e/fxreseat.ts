// Fx-reseat probe - the original 2026-12-14 trigger boundary, verified:
// a server restart mid-match must (1) scorchEarth-purge every fx object
// from the pre-restart generation and (2) leave the fx stage healthy so
// post-reseat spawns adopt, tick, and die on schedule. Before the arena
// the purge enumeration missed whole systems for years and the frozen
// generation burned into the terrain permanently.
//
// Chain: join bots match on the probe server -> push instrumented fakes
// into the real arrays -> kill the server (the dev-watch restart shape)
// -> restart -> post-reseat verdicts: fakes DISPOSED by the purge, new
// fakes adopt+tick+die on the live arrays (identity-stable registration).
//
// Run:  bun _tools/e2e/fxreseat.ts   (needs vite dev on :5400; spawns
// its own probe server on :8002 and reaps it after)
import { launchClient, closeClient } from './browser.ts';
import { execSync, spawn, type ChildProcess } from 'node:child_process';

const URL = process.env.FXRESEAT_URL ?? 'http://localhost:5400/quickjoin?server=127.0.0.1:8002&bots=6&autopilot=1&debug=1';

const serverPid = (): number | null => {
  try {
    const out = execSync('netstat -ano').toString();
    for (const line of out.split('\n')) {
      if (line.includes(':8002') && line.includes('LISTENING')) {
        const pid = Number(line.trim().split(/\s+/).pop());
        if (pid > 0) {return pid;}
      }
    }
  } catch { /* fallthrough */ }
  return null;
};

const spawnServer = (): ChildProcess => {
  const child = spawn('bun', ['src/server.ts'], {
    cwd: 'C:/TEMP/_WEB/FPSWebTest/server_bun',
    env: { ...process.env, FPS_PORT: '8002' },
    stdio: 'ignore',
  });
  return child;
};

// Boot the probe server if nobody owns :8002 yet.
let serverChild: ChildProcess | null = null;
if (!serverPid()) {
  serverChild = spawnServer();
  await new Promise((r) => setTimeout(r, 3000));
}

const client = await launchClient(URL);
let failures = 0;
const verdict = (ok: boolean, label: string, detail: unknown): void => {
  if (!ok) { failures += 1; }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} ${JSON.stringify(detail)}`);
};

interface ProbeFx {
  dead: boolean; updates: number; disposes: number;
  update(): void; dispose(): void;
}
interface ProbeWorld {
  scorches: ProbeFx[]; explosions: ProbeFx[];
}
const mkFakes = (): unknown => ({
  dead: false, updates: 0, disposes: 0,
  update(): void { (this as { updates: number }).updates += 1; },
  dispose(): void { (this as { disposes: number }).disposes += 1; },
});

try {
  await client.waitFor('t.demoManager', 60000);
  await client.waitFor('t.networkManager.isConnected()', 30000).catch((): void => console.log('warn: connect slow'));
  await new Promise((r) => setTimeout(r, 6000));

  // Generation 1: instrumented fakes in the real arrays.
  const g1 = await client.page.evaluate((mkSrc): unknown => {
    const w = (window as unknown as { __test: { world: ProbeWorld } }).__test.world;
    const mk = eval(`(${mkSrc})`) as () => ProbeFx;
    const a = mk(); const b = mk();
    w.scorches.push(a, b);
    (window as unknown as { __fxG1: ProbeFx[] }).__fxG1 = [a, b];
    return { scorches: w.scorches.length };
  }, mkFakes.toString()) as { scorches: number };
  console.log('gen1 pushed:', JSON.stringify(g1));
  await new Promise((r) => setTimeout(r, 1200));
  const g1tick = await client.page.evaluate((): number[] =>
    ((window as unknown as { __fxG1: ProbeFx[] }).__fxG1).map((f): number => f.updates));
  verdict(g1tick.every((u): boolean => u > 0), 'gen1: fakes tick pre-restart', { g1tick });

  // THE RESTART - the dev-watch shape: kill, gap, respawn.
  const pid = serverPid();
  if (!pid) {
    verdict(false, 'probe server exists', {});
    throw new Error('no server on 8002');
  }
  execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' });
  console.log('server killed - restarting');
  await new Promise((r) => setTimeout(r, 1500));
  serverChild = spawnServer();

  // Recovery window: rejoin needs the server up + the client's flap-damper.
  console.log('watching 35s recovery');
  await new Promise((r) => setTimeout(r, 35_000));

  // Verdict 1: the purge. scorchEarth disposes EVERY entry of the old
  // generation - the instrumented fakes must show disposes > 0.
  const purged = await client.page.evaluate((): unknown => {
    const g1arr = (window as unknown as { __fxG1: ProbeFx[] }).__fxG1;
    return { disposes: g1arr.map((f): number => f.disposes) };
  }) as { disposes: number[] };
  verdict(purged.disposes.every((d): boolean => d > 0), 'purge: scorchEarth disposed the old generation', purged);

  // Verdict 2: post-reseat fx health. New fakes must adopt+tick on the
  // same array identities (registration is stable across the reseat).
  const g2 = await client.page.evaluate((mkSrc): unknown => {
    const w = (window as unknown as { __test: { world: ProbeWorld } }).__test.world;
    const mk = eval(`(${mkSrc})`) as () => ProbeFx;
    const a = mk(); const b = mk();
    w.scorches.push(a, b);
    (window as unknown as { __fxG2: ProbeFx[] }).__fxG2 = [a, b];
    return { scorchesNow: w.scorches.length };
  }, mkFakes.toString()) as { scorchesNow: number };
  await new Promise((r) => setTimeout(r, 1500));
  const g2tick = await client.page.evaluate((): number[] =>
    ((window as unknown as { __fxG2: ProbeFx[] }).__fxG2).map((f): number => f.updates));
  verdict(g2tick.every((u): boolean => u > 0), 'post-reseat: new fakes adopt+tick', { g2, g2tick });

  // Verdict 3: they die on schedule (scorch ttl 8s - deadline reaping is
  // wall-clock even if something in the reseat broke the tick again).
  await new Promise((r) => setTimeout(r, 11_000));
  const g2dead = await client.page.evaluate((): unknown => {
    const w = (window as unknown as { __test: { world: ProbeWorld } }).__test.world;
    const fakish = w.scorches.filter((o): boolean => typeof o.updates === 'number');
    return { fakesLeft: fakish.length };
  }) as { fakesLeft: number };
  verdict(g2dead.fakesLeft === 0, 'post-reseat: entries die on schedule', g2dead);

  console.log(failures === 0 ? 'FXRESEAT PASS' : `FXRESEAT FAIL (${failures} verdicts)`);
  if (failures > 0) { process.exitCode = 1; }
} finally {
  await closeClient(client);
  // Reap the probe server - a detached survivor holds :8002 for the next run.
  const endPid = serverPid();
  if (endPid) {
    try { execSync(`taskkill /PID ${endPid} /F`, { stdio: 'ignore' }); } catch { /* best effort */ }
  }
  void serverChild;
}
