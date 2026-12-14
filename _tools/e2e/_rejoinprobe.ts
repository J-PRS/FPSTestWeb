// Reconnect UX probe: kill the server mid-game and restart it - the exact
// dev-watch restart scenario JP keeps hitting live. Verdicts: the session
// veil must NEVER arm through the reconnect window (4929b4d0), the client
// must re-seat (not zombie), and control/truth must return. Run:
//   bun _tools/e2e/_rejoinprobe.ts
// Requires the probe server on 8002 and the preview build on 5500.
import { launchClient, closeClient } from './browser.ts';
import { execSync, spawn } from 'node:child_process';

const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8002&bots=8&autopilot=1&debug=1';
const client = await launchClient(URL);

const lines: string[] = [];
client.page.on('console', (msg): void => {
  const t = msg.text();
  if (/veil|rejoin|reconnect|seat|disconnect|CONNECTION|resync|lane|epoch|snap/i.test(t)) {
    lines.push(`${new Date().toISOString().slice(11, 19)} ${t.slice(0, 200)}`);
  }
});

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

try {
  await client.page.waitForFunction('window.__perf', { timeout: 120000 });
  console.log('client up - stabilizing 20s');
  await new Promise((r) => setTimeout(r, 20000));

  // Veil sampler: 250ms cadence through the whole window. The veil arms
  // for seconds at a time when it fires, so 250ms cannot miss it.
  const veilTrace: number[] = [];
  const bwTrace: string[] = [];
  let sampling = true;
  const sampler = (async (): Promise<void> => {
    while (sampling) {
      try {
        const v = await client.page.evaluate('document.getElementById("session-veil") ? 1 : 0') as number;
        veilTrace.push(v);
      } catch { /* page busy */ }
      try {
        const bw = await client.page.evaluate('JSON.stringify(window.__netBw ?? null)') as string;
        bwTrace.push(bw);
      } catch { /* page busy */ }
      await new Promise((r) => setTimeout(r, 250));
    }
  })();

  const pid = serverPid();
  console.log(`pre-kill: serverPid=${pid}`);
  if (!pid) {
    console.log('FAIL: no server on 8002 - start one first');
    process.exit(1);
  }

  console.log('killing server - the dev-watch restart shape');
  try { execSync(`taskkill /PID ${pid} /F`); } catch (e) { console.log('taskkill err:', String(e).slice(0, 60)); }

  // dev-watch gaps ~1s before the child comes back; mimic that.
  await new Promise((r) => setTimeout(r, 1500));
  console.log('restarting server');
  const child = spawn('bun', ['src/server.ts'], {
    cwd: 'C:/TEMP/_WEB/FPSWebTest/server_bun',
    env: { ...process.env, FPS_PORT: '8002' },
    detached: true, stdio: 'ignore',
  });
  child.unref();

  // Watch recovery: the flap-damper backoff caps rejoin latency; give it
  // generous room, then read the truth.
  console.log('watching 40s recovery window');
  await new Promise((r) => setTimeout(r, 40000));
  sampling = false;
  await sampler;

  const post = await client.page.evaluate(`(() => {
    const out = {};
    try { out.bootState = window.__bootState ?? null; } catch {}
    try { out.veil = document.getElementById('session-veil') ? 1 : 0; } catch {}
    try {
      const ri = window.__renderer?.info;
      out.gpu = ri ? { geo: ri.memory.geometries, tex: ri.memory.textures } : null;
    } catch {}
    return out;
  })()`).catch((): null => null);
  console.log('post-rejoin state:', JSON.stringify(post));

  const maxVeil = Math.max(...veilTrace, 0);
  const veilSamples = veilTrace.length;
  console.log(`verdict: veil max=${maxVeil} across ${veilSamples} samples (0 = no blackout ever - PASS; 1 = veil armed - FAIL)`);
  // Re-seat verdict: the bandwidth trace must end connected with live
  // downlink (server streaming snapshots at us again). Print a compressed
  // timeline - one entry per state change - so the dip+recovery is visible.
  const last = bwTrace.length ? JSON.parse(bwTrace[bwTrace.length - 1]) as { conn: boolean; down: number } | null : null;
  let prev = '';
  const compressed: string[] = [];
  for (let i = 0; i < bwTrace.length; i++) {
    if (bwTrace[i] !== prev) {compressed.push(`  t+${(i / 4).toFixed(1)}s ${bwTrace[i]}`); prev = bwTrace[i];}
  }
  console.log('bandwidth timeline (state changes only):');
  for (const c of compressed.slice(0, 30)) {console.log(c);}
  const reseated = last !== null && last.conn === true && last.down > 0;
  console.log(`verdict: re-seat=${reseated ? 'PASS' : 'FAIL'} (final conn=${last?.conn} down=${last?.down}B/s)`);
} finally {
  await closeClient(client);
}

console.log('--- reconnect-window log lines ---');
for (const l of lines) {console.log(l);}
console.log('--- end ---');
