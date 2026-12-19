/**
 * env.ts - spawn the dev stack for E2E specs: vite dev server + bun game
 * server on dedicated ports, ready-waited, killed on exit.
 *
 * Specs call `stack = await upStack()` → `stack.clientUrl(room)` → down.
 */
import { spawn, type Subprocess } from 'bun';
import dgram from 'node:dgram';
import net from 'node:net';
import { execFileSync } from 'node:child_process';

const REPO = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

export interface Stack {
  clientPort: number;
  serverPort: number;
  clientUrl(extra?: string): string;
  serverMetrics(): Promise<Record<string, unknown>>;
  /** Spawned server's drained stdout (capped) - join/spec diagnostics. */
  serverLog(): string;
  down(): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Drained stdout tails for the current upStack's game-server spawns. */
const serverLogBufs: { log: string }[] = [];

async function waitHttp(url: string, timeoutMs = 30000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${url}`);
    await sleep(300);
  }
}

/** Other agents' listeners hold scattered ports - probe upward until one binds.
 *  TCP health alone isn't enough: a stale process may still own the UDP port
 *  (WebTransport shares the port number), which leaves wt clients talking to
 *  the stale server. Reject a port whose log reports a failed WT bind. */
/** WebTransport shares the TCP port number on UDP - a stale server that
 *  owns UDP:<port> would hijack wt clients even though our TCP bind won.
 *  Probe the UDP side directly (the server's own WT bind verdict is too
 *  flaky on Windows to trust as the port gate). */
function udpFree(port: number): Promise<boolean> {
  return new Promise((res) => {
    const s = dgram.createSocket('udp4');
    s.once('error', () => { s.close(); res(false); });
    s.once('listening', () => { s.close(); res(true); });
    s.bind(port, '0.0.0.0');
  });
}

/** TCP half of the free-port probe - same ghost-listener class as UDP: an
 *  orphaned vite/bun child outliving its killed wrapper would otherwise
 *  pass waitHttp while our strictPort spawn dies, then survive down() (not
 *  our child) and haunt every later stack on that port. */
function tcpFree(port: number): Promise<boolean> {
  // Windows can still bind 127.0.0.1:<port> while a foreign 0.0.0.0:<port>
  // vite owns the wildcard listener, so a bind probe is not evidence of
  // freedom here. Connecting is: any listener at all makes the port unsafe
  // for waitHttp's identity-blind readiness check.
  return new Promise((res) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    const done = (free: boolean): void => { s.destroy(); res(free); };
    s.once('connect', () => done(false));
    s.once('error', () => done(true));
    s.setTimeout(500, () => done(false));
  });
}

/** Kill whatever LISTENs on `port` - catches the orphaned grandchildren
 *  (npx shims spawn real vite/bun children; killing the shim leaves the
 *  real process) that child-handle kill() always misses on Windows. */
function killByPort(port: number): void {
  try {
    const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8', timeout: 8000 });
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes('LISTENING')) {continue;}
      const m = line.match(/:(\d+)\s+\S+\s+LISTENING\s+(\d+)/);
      if (m && Number(m[1]) === port && Number(m[2]) !== process.pid) {
        try { process.kill(Number(m[2])); } catch { /* already gone */ }
      }
    }
  } catch { /* netstat unavailable - child kill still ran */ }
}

/** Bun's kill() stops only the direct npx/cmd shim on Windows; the real
 *  vite/server grandchild then keeps the probe port forever. taskkill /T
 *  is ownership-exact: it reaps only the tree this stack spawned. */
function killProcTree(p: Subprocess): void {
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/F', '/T', '/PID', String(p.pid)], { stdio: 'ignore' }); return; } catch { /* already dead */ }
  }
  try { p.kill(); } catch { /* already dead */ }
}

async function spawnGameServer(procs: Subprocess[], from: number): Promise<number> {
  for (let port = from; port < from + 60; port++) {
    if (!await udpFree(port) || !await tcpFree(port)) {continue;}
    console.error(`game server probe: trying ${port}`);
    // E2E_CPU_PROF=1 → bun CPU-profiles the game server and writes a
    // grep-friendly markdown report on exit (_tools/e2e/profout/).
    const prof = process.env.E2E_CPU_PROF ? ['--cpu-prof', '--cpu-prof-md', '--cpu-prof-dir', `${REPO}_tools/e2e/profout`] : [];
    const proc = spawn([process.execPath, ...prof, 'src/server.ts'], {
      cwd: `${REPO}server_bun`,
      // Admin ops (dropsock/kick/demodump) need a token - default one so
      // harnesses don't silently 403 when the runner forgot to export it.
      env: { ...process.env, FPS_PORT: String(port), FPS_ADMIN_TOKEN: process.env.FPS_ADMIN_TOKEN ?? 'testadmin',
        // The RTC/P2P lanes are parked on prod (2026-11-22) but kept in-tree
        // for LAN-duel dev - the e2e specs that exercise them need the lane on.
        FPS_RTC: process.env.FPS_RTC ?? '1' },
      stdout: 'pipe', stderr: 'pipe',
    });
    procs.push(proc);
    // Drain stdout for the life of the proc (a full pipe stalls the child),
    // keeping only the early bytes needed for the WT-bind verdict.
    let earlyLog = '';
    serverLogBufs.push({ get log() { return earlyLog; } });
    const dec = new TextDecoder();
    const drain = async (stream: ReadableStream<Uint8Array> | null) => {
      if (!stream) return;
      const reader = stream.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        earlyLog += dec.decode(value);
        if (earlyLog.length > 65536) earlyLog = earlyLog.slice(-65536);
      }
    };
    void drain(proc.stdout as ReadableStream<Uint8Array>);
    // logger.warn/error go to stderr - drain it or warns are invisible
    // AND a full stderr pipe eventually stalls the child.
    void drain(proc.stderr as ReadableStream<Uint8Array>);
    try {
      await waitHttp(`http://127.0.0.1:${port}/health`, 4000);
      // waitHttp answers on ANY listener - a stale server from an earlier
      // run (killed npx wrapper orphans the real process on Windows) would
      // pass the check while our spawn dies on EADDRINUSE. If our child
      // already exited, the port belongs to a ghost - move on.
      await sleep(300);
      if (proc.exitCode !== null) { continue; }
      // WT's bind verdict can land seconds in, but udpFree already proved
      // the contended half; wait only long enough to catch an immediate race.
      // 'disabled'/'unavailable' are intentional (no certs) - valid port;
      // 'failed to start' is fine now that udpFree pre-checks the UDP side.
      const verdict = /WebTransport (listening|server failed to start|disabled|addon unavailable)|EADDRINUSE/;
      const t0 = Date.now();
      while (!verdict.test(earlyLog) && Date.now() - t0 < 1200) await sleep(100);
      if (/EADDRINUSE/.test(earlyLog)) { const p = procs.pop(); if (p) {killProcTree(p);} continue; }
      return port;
    } catch (e) {
      console.error(`game server port ${port} failed health wait: ${String(e).slice(0, 120)} log=${JSON.stringify(earlyLog.slice(-500))}`);
      const p = procs.pop(); if (p) {killProcTree(p);}
    }
  }
  throw new Error('no free port for game server');
}

export async function upStack(opts: { clientPort?: number; serverPort?: number } = {}): Promise<Stack> {
  const procs: Subprocess[] = [];
  serverLogBufs.length = 0;
  const down = async () => {
    for (const p of procs) {
      try {
        // cpu-prof only flushes on a graceful exit, and Windows kill() is
        // TerminateProcess (no SIGTERM reaches bun) - the server exposes
        // /dev/shutdown for exactly this door; hit it and give the child
        // its flush window before falling back to a hard kill.
        if (process.env.E2E_CPU_PROF) {
          try { await fetch(`http://localhost:${serverPort}/dev/shutdown`); } catch { /* dead */ }
          for (let i = 0; i < 30 && p.exitCode === null; i++) {await sleep(200);}
        }
        killProcTree(p);
      } catch { /* already dead */ }
    }
    // Orphan sweep: children killed above only reap their handle - npx/cmd
    // grandchildren holding the listener survive and impersonate the next
    // stack's health check. Kill whatever owns our ports outright.
    if (opts.clientPort === undefined) {killByPort(clientPort);}
    if (opts.serverPort === undefined) {killByPort(serverPort);}
  };

  const serverPort = opts.serverPort ?? await spawnGameServer(procs, 8477);

  const clientPort = await (async () => {
    if (opts.clientPort) return opts.clientPort;
    for (let port = 5399; port < 5459; port++) {
      // A ghost listener on this port would pass waitHttp while our
      // strictPort spawn dies - skip busy ports outright.
      if (!await tcpFree(port)) {continue;}
      // Windows: npx is a .cmd shim, uv_spawn needs the explicit filename.
      const p = spawn([process.platform === 'win32' ? 'npx.cmd' : 'npx', 'vite', '--port', String(port), '--strictPort'], {
        cwd: `${REPO}client`,
        env: { ...process.env },
        stdout: 'ignore', stderr: 'ignore',
      });
      procs.push(p);
      try {
        await waitHttp(`http://localhost:${port}/`, 8000);
        // Same ghost-listener guard as the game server - a stale vite
        // serves old code while our strictPort spawn has already died.
        await sleep(300);
        if (p.exitCode !== null) continue;
        return port;
      } catch {
        const p = procs.pop(); if (p) {killProcTree(p);}
      }
    }
    throw new Error('no free port for vite');
  })();

  return {
    clientPort,
    serverPort,
    // 127.0.0.1 not localhost: Chrome resolves localhost→::1 first, and a
    // stale server bound on IPv6 loopback would silently win the ws while
    // IPv4 probes hit the spawned server - a split-brain that hid real
    // bugs for hours.
    clientUrl: (extra = '') => `http://127.0.0.1:${clientPort}/?server=127.0.0.1:${serverPort}${extra}`,
    // /metrics is ops-gated - the same token the stack default-armed.
    serverMetrics: async () => (await fetch(`http://localhost:${serverPort}/metrics`,
      { headers: { authorization: `Bearer ${process.env.FPS_ADMIN_TOKEN ?? 'testadmin'}` } })).json() as Promise<Record<string, unknown>>,
    serverLog: () => serverLogBufs.map(b => b.log).join('\n'),
    down,
  };
}
