/** profload -- one-command server CPU profile under real-socket load.
 *
 *  Why this exists: every prior profile round leaked netBot/server
 *  zombies that contaminated the next measurement, and `--cpu-prof`
 *  needed a graceful shutdown to flush. This runner tracks every child
 *  it spawns and kills them in `finally` -- zombies are impossible.
 *
 *  Usage:
 *    bun _tools/profload.ts --bots 64 --rooms prof1,prof2
 *    bun _tools/profload.ts --bots 64 --cpuprof --secs 60
 *    bun _tools/profload.ts --bots 64 --fleet 4 --drivers 4 --secs 60
 *    bun _tools/profload.ts --attach 8001 --secs 30   # measure a live server only
 *
 *  Env: FPS_PORT (default 8001) FPS_MAP (optional map override).
 */

import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const arg = (k: string, d = ''): string => {
  const i = process.argv.indexOf(`--${k}`);
  return i !== -1 ? process.argv[i + 1] ?? '1' : d;
};
// Port: explicit --port pins (preflight kills its holders). Default is a
// free port scanned from 8100 -- a run can NEVER race a pre-existing dev
// server on :8000 or a leftover profload server on :8001.
const PINNED = arg('port', '');
const BOTS = Number.parseInt(arg('bots', '64'), 10);
const ROOMSPEC = arg('roomspec', '');
const ROOMS = ROOMSPEC
  ? Array.from({ length: Number.parseInt(ROOMSPEC.split('=')[1] ?? '1', 10) }, (_, i) => `${ROOMSPEC.split('=')[0]}-${i + 1}`)
  : arg('rooms', 'prof1,prof2').split(',');
const MODE = arg('mode', 'ctf');
const PARK = process.argv.includes('--park');
const SECS = Number.parseInt(arg('secs', '60'), 10);
const SETTLE = Number.parseInt(arg('settle', '18'), 10);
const JOINPAR = arg('join-parallel', '1'); // waves of N concurrent connects per driver
const JOINPACE = arg('join-pace', '10');
const DRIVERS = Number.parseInt(arg('drivers', '1'), 10);
if (!Number.isInteger(DRIVERS) || DRIVERS < 1 || DRIVERS > 16) {throw new Error('--drivers must be an integer 1..16');}
const CPUPROF = process.argv.includes('--cpuprof');
const ATTACH = process.argv.includes('--attach');
const FLEET = Number.parseInt(arg('fleet', '0'), 10);
if (!Number.isInteger(FLEET) || FLEET < 0 || FLEET > 16) {throw new Error('--fleet must be an integer 0..16');}
if (FLEET > 0 && CPUPROF) {throw new Error('--fleet cannot combine with --cpuprof yet: the flag would profile only the matchmaker, not the workers');}
if (FLEET > 0 && ATTACH) {throw new Error('--fleet spawns its own fleet; attach mode measures a single existing server');}
const KEEP = process.argv.includes('--keep');
const BUN = process.execPath; // the bun binary running this script
const PROF_DIR = '_scratch/profiles'; // ignored scratch - server_bun root must stay rootcheck-clean

const kids: ReturnType<typeof Bun.spawn>[] = [];
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const log = (s: string) => console.log(`[profload] ${s}`);

function killAll(reason: string): void {
  for (const p of kids) {
    try { if (p.exitCode === null) {p.kill();} } catch { /* already gone */ }
  }
  if (kids.length > 0) {log(`killed ${kids.length} children (${reason})`);}
}

/** PIDs of processes holding a LISTEN socket on the port (netstat). */
function portHolders(port: number): number[] {
  const out = spawnSync('netstat', ['-ano', '-p', 'tcp']).stdout.toString();
  return [...new Set([...out.matchAll(new RegExp(`:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`, 'g'))].map(m => +m[1]!))];
}

// Run identity: the spawned server echoes this token on /health -- a
// stale listener answering the port can never pass as ours.
const BOOT = `pl${process.pid.toString(36)}${Math.floor(Math.random() * 46656).toString(36)}`;
// Port list: --port pins one; default scans 8100+ (netstat misses
// half-bound/TIME_WAIT holders, so the spawn loop below also retries
// the next port when the server exits before answering /health).
let PORT = ATTACH ? Number.parseInt(arg('attach', '8001'), 10)
  : PINNED ? Number.parseInt(PINNED, 10) : 0;

/** Track a spawned child + log mid-run exits -- a crashed bot/server
 *  was previously invisible (players quietly drained to 0). */
let DONE = false;
function track(p: ReturnType<typeof Bun.spawn>, tag: string): void {
  kids.push(p);
  if (p.exited) {void p.exited.then((c): void => { if (!DONE) {log(`${tag} pid=${p.pid} exited code=${c} mid-run`);} });}
}

function taskkill(pid: number): void {
  spawnSync('taskkill', ['/F', '/PID', String(pid)]);
}

function portRangeFree(start: number, count: number): boolean {
  for (let p = start; p < start + count; p += 1) {
    if (portHolders(p).length > 0) {return false;}
  }
  return true;
}

async function healthOk(port: number, boot?: string): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) {return false;}
    if (boot === undefined) {return true;}
    return ((await r.json()) as { boot?: string | null }).boot === boot;
  } catch { return false; }
}

const KEY = process.env.FPS_ADMIN_TOKEN ?? 'plkey';

async function metrics(port: number): Promise<Record<string, unknown> | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/metrics?key=${KEY}`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) {return null;}
    return await r.json() as Record<string, unknown>;
  } catch { return null; }
}

type WireKinds = { rx: Record<string, { b?: number; f?: number }> | null; tx: Record<string, { b?: number; f?: number }> | null };

async function wireKinds(port: number): Promise<WireKinds | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/wire?key=${KEY}`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) {return null;}
    const j = await r.json() as { rxByKind?: Record<string, { b?: number; f?: number }>; txByKind?: Record<string, { b?: number; f?: number }> };
    return { rx: j.rxByKind ?? null, tx: j.txByKind ?? null };
  } catch { return null; }
}

async function wireKindsSum(ports: number[]): Promise<WireKinds | null> {
  const out: WireKinds = { rx: {}, tx: {} };
  let any = false;
  for (const port of ports) {
    const w = await wireKinds(port);
    if (!w) {continue;}
    any = true;
    for (const lane of ['rx', 'tx'] as const) {
      for (const [kind, row] of Object.entries(w[lane] ?? {})) {
        const acc = out[lane]![kind] ?? { b: 0, f: 0 };
        acc.b = (acc.b ?? 0) + (row.b ?? 0);
        acc.f = (acc.f ?? 0) + (row.f ?? 0);
        out[lane]![kind] = acc;
      }
    }
  }
  return any ? out : null;
}

async function workerMetricRows(ports: number[]): Promise<Record<string, unknown>[] | undefined> {
  if (ports.length === 0) {return undefined;}
  const rows: Record<string, unknown>[] = [];
  for (const port of ports) {
    const m = await metrics(port) as { players?: number; bandwidth?: { tickMs?: { avg?: number; max?: number }; tickFramesDroppedPerSec?: number; tickFramesHeldPerSec?: number; sendsPerSec?: number; scanMs?: number; frameMs?: number } } | null;
    if (!m) {continue;}
    rows.push({
      port,
      players: m.players,
      tickMsAvg: m.bandwidth?.tickMs?.avg,
      tickMsMax: m.bandwidth?.tickMs?.max,
      dropped: m.bandwidth?.tickFramesDroppedPerSec,
      held: m.bandwidth?.tickFramesHeldPerSec,
      sendsPerSec: m.bandwidth?.sendsPerSec,
      scanMs: m.bandwidth?.scanMs,
      frameMs: m.bandwidth?.frameMs,
    });
  }
  return rows.length > 0 ? rows : undefined;
}

async function fleetWorkers(port: number): Promise<{ id: string; port: number; up: boolean; ccu: number; rooms: string[] }[] | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/fleet`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) {return null;}
    const j = await r.json() as { workers?: { id: string; port: number; up: boolean; ccu: number; rooms: string[] }[] };
    return j.workers ?? null;
  } catch { return null; }
}

/** Server CPU% of one core over `secs` wall -- (CPU time delta)/wall.
 *  Aborts when the measured parent dies mid-window: a dead server's
 *  delta reads as a negative/garbage number, not a measurement. Fleet
 *  mode sums matchmaker + worker CPU so ccuPerCore prices the whole plane. */
async function cpuPct(pids: number[], secs: number, srv?: ReturnType<typeof Bun.spawn>): Promise<{ total: number; parts: number[] }> {
  const cpuOf = (p: number): number => {
    const out = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${p}).CPU`]).stdout.toString().trim();
    return Number.parseFloat(out) || 0;
  };
  const a = pids.map(cpuOf);
  const deadline = secs * 1000;
  const t0 = Date.now();
  while (Date.now() - t0 < deadline) {
    if (srv && srv.exitCode !== null) {throw new Error(`server exited ${srv.exitCode} mid-measurement -- see ${serverLog}`);}
    await sleep(250);
  }
  const b = pids.map(cpuOf);
  const parts = b.map((end, i): number => ((end - a[i]!) / secs) * 100);
  return { total: parts.reduce((n, x): number => n + x, 0), parts };
}

const serverLog = `_tools/devin_scratch/profload_server.log`;

/** `--sweep`: kill every lingering netBot bun process AND every server
 *  holding a port in the run range (8100-8199) -- zombies from sessions
 *  that died without finally. :8000 dev servers are out of range by
 *  construction and never touched. */
if (process.argv.includes('--sweep')) {
  const out = spawnSync('powershell', ['-NoProfile', '-Command',
    "Get-CimInstance Win32_Process -Filter \"name='bun.exe'\" | Where-Object { $_.CommandLine -match 'netBot' } | Select-Object -ExpandProperty ProcessId"],
  ).stdout.toString();
  const pids = [...new Set(out.match(/\d+/g) ?? [])].map(Number).filter(p => p !== process.pid);
  for (const pid of pids) {taskkill(pid);}
  let portKills = 0;
  for (let p = 8100; p < 8200; p++) {for (const pid of portHolders(p)) {taskkill(pid); portKills += 1;}}
  console.log(`[profload] swept ${pids.length} netBot processes, ${portKills} stale 81xx servers`);
  process.exit(0);
}

let serverPid = 0;
let measured = { total: -1, parts: [] as number[] };
let serverSpawnedAt = 0;
let profileSkipSeconds = 0;
let srv: ReturnType<typeof Bun.spawn> | null = null;
let workerPorts: number[] = [];
try {
  if (!ATTACH) {
    // Preflight on a PINNED port only -- holders are stale servers from
    // prior rounds. An auto-picked port is already free by construction.
    if (PINNED) {
      for (let p = PORT; p <= PORT + FLEET; p += 1) {
        for (const pid of portHolders(p)) {
          log(`killing stale :${p} holder pid=${pid}`);
          taskkill(pid);
        }
      }
      await sleep(1200);
    }

    if (CPUPROF) {mkdirSync(PROF_DIR, { recursive: true });}
    const argv = [BUN, ...(CPUPROF ? ['--cpu-prof', `--cpu-prof-dir=../${PROF_DIR}`] : []), ...(arg('preload', '') ? ['--preload', arg('preload')] : []), FLEET > 0 ? 'src/fleet.ts' : 'src/server.ts'];
    // Retry on successive ports -- a holder that slips between the scan
    // and the bind (or a TIME_WAIT ghost netstat misses) is skipped, not fatal.
    // Fleet mode needs consecutive ports: matchmaker on PORT, workers on +1..+N.
    const span = FLEET + 1;
    for (let p = PORT || 8100; p <= 8200 - span; p++) {
      if (!PINNED && !portRangeFree(p, span)) {continue;}
      PORT = p;
      workerPorts = FLEET > 0 ? Array.from({ length: FLEET }, (_, i) => PORT + i + 1) : [];
      // Per-port log -- a shared file clobbers the failed attempt's exit
      // reason (observed: 8100 died code=1, its log was never preserved).
      const attemptLog = serverLog.replace(/\.log$/, `_${p}.log`);
      try { unlinkSync(attemptLog); } catch { /* none yet */ }
      const file = Bun.file(attemptLog);
      serverSpawnedAt = Date.now();
      srv = Bun.spawn(argv,
        {
          cwd: 'server_bun',
          env: { ...process.env, FPS_PORT: String(PORT), FPS_NO_WT: '1', FPS_NO_STANDING: '1', FPS_BOOT: BOOT, FPS_ADMIN_TOKEN: KEY, ...(FLEET > 0 ? { FPS_FLEET_WORKERS: String(FLEET) } : {}) },
          stdout: file,
          stderr: file,
          stdin: 'ignore',
        },
      );
      track(srv, 'server');
      serverPid = srv.pid;
      log(`server pid=${serverPid} (cpuprof=${CPUPROF}, fleet=${FLEET || 'off'}, port=${PORT}) -- waiting for /health`);
      const ready = async (): Promise<boolean> => {
        if (!(await healthOk(PORT, FLEET > 0 ? undefined : BOOT))) {return false;}
        if (FLEET === 0) {return true;}
        return (await fleetWorkers(PORT))?.filter((w): boolean => w.up).length === FLEET;
      };
      const t0 = Date.now();
      while (!(await ready())) {
        if (srv.exitCode !== null) {break;}
        if (Date.now() - t0 > 20000) {throw new Error('server never came up -- see ' + attemptLog);}
        await sleep(500);
      }
      if (await ready()) {break;}
      if (!PINNED) {log(`port ${PORT} failed (server exited ${srv.exitCode}) -- trying next`); continue;}
      throw new Error(`server exited ${srv.exitCode} -- see ${attemptLog}`);
    }
    const up = await healthOk(PORT, FLEET > 0 ? undefined : BOOT);
    if (!up) {throw new Error('no bindable port -- see _tools/devin_scratch/profload_server_*.log');}
    log('server up');
  } else {
    serverPid = portHolders(PORT)[0] ?? 0;
    if (!serverPid) {throw new Error(`no :${PORT} listener to attach to`);}
    log(`attached to :${PORT} server pid=${serverPid}`);
  }

  const workerPids = workerPorts.map((p): number => portHolders(p)[0] ?? 0);
  if (workerPids.some((p): boolean => p === 0)) {throw new Error(`fleet worker port/pid mismatch: ports=${workerPorts.join(',')} pids=${workerPids.join(',')}`);}
  const measurePids = [serverPid, ...workerPids];
  const measurePorts = FLEET > 0 ? workerPorts : [PORT];
  const readPlayers = async (): Promise<number> => {
    if (FLEET > 0) {
      return (await fleetWorkers(PORT))?.filter((w): boolean => w.up).reduce((n, w): number => n + w.ccu, 0) ?? 0;
    }
    return ((await metrics(PORT)) as { players?: number } | null)?.players ?? 0;
  };

  // wideSoak is the live driver (server_bun/tools/netBot.ts was retired).
  // High-CCU runs split rooms across driver processes so the measurement is
  // not capped by one client harness event loop before the server saturates.
  const driverCount = Math.min(DRIVERS, ROOMS.length);
  for (let d = 0; d < driverCount; d += 1) {
    const start = Math.floor((d * ROOMS.length) / driverCount);
    const end = Math.floor(((d + 1) * ROOMS.length) / driverCount);
    const chunk = ROOMS.slice(start, end);
    const logPath = `_tools/devin_scratch/profload_rooms${driverCount > 1 ? `_${d}` : ''}.log`;
    try { unlinkSync(logPath); } catch { /* none yet */ }
    track(Bun.spawn(
      [BUN, '../tools/netbot/wideSoak.ts', '--rooms', String(chunk.length), '--bots', String(Math.ceil(BOTS / ROOMS.length)),
        '--seconds', String(SETTLE + SECS + 150), '--pace', JOINPACE, '--join-parallel', JOINPAR, '--url', `ws://localhost:${PORT}/ws`, '--roombase', chunk[0] ?? 'prof', '--roomlist', chunk.join(','), '--mode', MODE, '--key', KEY, ...(PARK ? ['--park'] : []), ...(FLEET > 0 ? ['--resolve'] : [])],
      { cwd: 'server_bun', stdout: Bun.file(logPath), stderr: Bun.file(logPath), stdin: 'ignore' },
    ), `netBot${d}`);
  }
  log(`${BOTS} bots across ${ROOMS.length} rooms via ${driverCount} driver(s) -- settling ${SETTLE}s`);
  await sleep(SETTLE * 1000);

  // Serial-paced joins outrun the settle window at any real bot count
  // (~200ms each → 250 bots ≈ 50s) - poll until the herd seats instead
  // of sampling once at the deadline, or the cpuPct is measured on a
  // half-empty room and the per-seat cost reads falsely low.
  let players = 0;
  const seatDeadline = Date.now() + 120_000;
  for (;;) {
    players = await readPlayers();
    if (players >= Math.ceil(BOTS * 0.75) || Date.now() > seatDeadline) {break;}
    await sleep(2000);
  }
  if (players < Math.ceil(BOTS * 0.75)) {log(`WARNING players=${players} < expected ${BOTS} after extended settle -- bots died or never joined (see profload_*.log); measurement is suspect`);}
  const m0 = FLEET > 0 ? null : await metrics(PORT);
  const w0 = await wireKindsSum(measurePorts);
  log(`players=${players} -- measuring ${SECS}s across ${measurePids.length} process(es)`);
  profileSkipSeconds = serverSpawnedAt > 0 ? Math.max(0, (Date.now() - serverSpawnedAt) / 1000) : 0;
  measured = await cpuPct(measurePids, SECS, srv);
  const m1 = FLEET > 0 ? null : await metrics(PORT);

  const w1 = await wireKindsSum(measurePorts);
  const diffKinds = (a: Record<string, { b?: number; f?: number }> | null | undefined, b: Record<string, { b?: number; f?: number }> | null | undefined): Record<string, { b: number; f: number }> | null => {
    if (!b) {return null;}
    const out: Record<string, { b: number; f: number }> = {};
    for (const [k, v] of Object.entries(b)) {
      const d = { b: (v.b ?? 0) - (a?.[k]?.b ?? 0), f: (v.f ?? 0) - (a?.[k]?.f ?? 0) };
      if (d.b !== 0 || d.f !== 0) {out[k] = d;}
    }
    return out;
  };
  const rx = w1 ? { rx: diffKinds(w0?.rx, w1.rx), tx: diffKinds(w0?.tx, w1.tx) } : null;
  const bw = (m1 as { bandwidth?: { tickMs?: { avg?: number; max?: number }; phaseMs?: Record<string, number>; tickFramesDroppedPerSec?: number; tickFramesHeldPerSec?: number } } | null)?.bandwidth;
  players = await readPlayers();
  const fleetEnd = FLEET > 0 ? await fleetWorkers(PORT) : null;
  const workerMetrics = await workerMetricRows(measurePorts);
  if (rx) {log(`rxByKind: ${JSON.stringify(rx.rx)}\ntxByKind: ${JSON.stringify(rx.tx)}`);}
  console.log(JSON.stringify({
    cpuPct: +measured.total.toFixed(1),
    processCpuPct: Object.fromEntries(measured.parts.map((p, i): [string, number] => [FLEET > 0 ? (i === 0 ? 'matchmaker' : `w${i - 1}`) : 'server', +p.toFixed(1)])),
    players,
    tickMsAvg: bw?.tickMs?.avg,
    tickMsMax: bw?.tickMs?.max,
    dropped: bw?.tickFramesDroppedPerSec,
    held: bw?.tickFramesHeldPerSec,
    sendsPerSec: (bw as { sendsPerSec?: number } | undefined)?.sendsPerSec,
    sendUsPerCall: (bw as { sendUsPerCall?: number } | undefined)?.sendUsPerCall,
    cappedPerSec: (bw as { cappedPerSec?: number } | undefined)?.cappedPerSec,
    scansPerSec: (bw as { scansPerSec?: number } | undefined)?.scansPerSec,
    scanMs: (bw as { scanMs?: number } | undefined)?.scanMs,
    frameMs: (bw as { frameMs?: number } | undefined)?.frameMs,
    phaseMs: bw?.phaseMs,
    worstTicks: (bw as { worstTicks?: unknown } | undefined)?.worstTicks,
    // Per-thread CPU ms deltas (Linux /proc only) -- splits the JS loop
    // from native helper threads (GC/JIT/io) that cpuPct lumps together.
    threadCpu: ((): unknown => {
      const a = (m0 as { threadCpu?: { tid: number; comm: string; cpuMs: number }[] } | null)?.threadCpu;
      const b = (m1 as { threadCpu?: { tid: number; comm: string; cpuMs: number }[] } | null)?.threadCpu;
      if (!a || !b) {return undefined;}
      const aMap = new Map(a.map((t): [number, typeof t] => [t.tid, t]));
      return b.map((t): { comm: string; cpuMs: number } => ({ comm: t.comm, cpuMs: t.cpuMs - (aMap.get(t.tid)?.cpuMs ?? 0) }))
        .filter((t): boolean => t.cpuMs > 10);
    })(),
    perClientCorePct: players ? +(measured.total / players).toFixed(3) : null,
    ccuPerCore: players ? +(100 / (measured.total / players)).toFixed(0) : null,
    profileSkipSeconds: CPUPROF ? +profileSkipSeconds.toFixed(1) : undefined,
    fleet: FLEET > 0 ? FLEET : undefined,
    drivers: driverCount,
    workers: fleetEnd ?? undefined,
    workerMetrics,
    mode: MODE,
    parked: PARK,
  }, null, 1));
} finally {
  if (CPUPROF && !ATTACH) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/dev/shutdown?key=${KEY}`, { signal: AbortSignal.timeout(3000) });
      // Wait for actual exit -- the cpuprofile flushes on process end, and a
      // fixed window raced killAll below (observed: boot-only profiles).
      for (let i = 0; i < 75 && srv && srv.exitCode === null; i++) {await sleep(200);}
      const profs = readdirSync(PROF_DIR).filter(f => f.endsWith('.cpuprofile')).sort();
      log(`profile: ${PROF_DIR}/${profs[profs.length - 1]} (steady-state trim: bun _tools/cpuprof_sum.ts <file> 40 ${profileSkipSeconds.toFixed(1)})`);
    } catch { /* shutdown raced the kill below -- non-fatal */ }
  }
  DONE = true;
  if (!KEEP) {
    killAll('done');
    // Fleet workers are grandchildren of profload (children of the
    // matchmaker), so killAll cannot see them. The measured ports were
    // verified free before spawn, making their final holders ours.
    let workerKills = 0;
    for (const p of workerPorts) {for (const pid of portHolders(p)) {taskkill(pid); workerKills += 1;}}
    if (workerKills > 0) {log(`killed ${workerKills} fleet workers`);}
  } else {log(`--keep: leaving ${kids.length} children running`);}
}
