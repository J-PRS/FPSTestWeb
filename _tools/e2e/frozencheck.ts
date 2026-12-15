// Frozen-sphere falsifier: the sphereprobe convicted red+orange pairs as
// Projectile dbgCore/dbgWake hitbox overlays (debug=1 only). Open question:
// accumulating leak vs live-shell population. Live shells move hundreds of
// u/s and die in seconds, so any sphere at the SAME position+scale across
// two snapshots 30s apart is a corpse. Counts corpses, not just spheres.
import { launchClient, closeClient } from './browser.ts';
import { execSync, spawn } from 'node:child_process';
import { openSync } from 'node:fs';

const PORT = '8007';
const URL = `http://localhost:5500/quickjoin?server=127.0.0.1:${PORT}&bots=12&autopilot=1&debug=1`;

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
  const out = openSync('_tools/devin_scratch/frozencheck-server.log', 'a');
  spawn('bun', ['src/server.ts'], {
    cwd: 'C:/TEMP/_WEB/FPSWebTest/server_bun',
    env: { ...process.env, FPS_PORT: PORT },
    stdio: ['ignore', out, out], detached: true,
  }).unref();
};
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

const SNAP = `
(() => {
  const t = window.__test;
  const scene = (t && t.scene);
  if (!scene) { return { error: 'no scene' }; }
  const out = [];
  scene.traverse((o) => {
    if (o.isMesh && o.geometry && o.geometry.type === 'SphereGeometry'
        && o.material && o.material.type === 'MeshBasicMaterial'
        && o.material.wireframe === true) {
      let root = o;
      while (root.parent && root.parent.type !== 'Scene') { root = root.parent; }
      if (root !== o) { return; }
      out.push({
        x: Math.round(o.position.x * 10) / 10,
        y: Math.round(o.position.y * 10) / 10,
        z: Math.round(o.position.z * 10) / 10,
        s: Math.round(o.scale.x * 1000) / 1000,
        c: o.material.color.getHexString(),
        vis: o.visible,
      });
    }
  });
  return { spheres: out, n: out.length };
})()`;

killServer();
spawnServer();
if (!(await waitServerUp(15))) {
  console.log('server never came up - aborting');
  process.exitCode = 1;
  throw new Error('server bind failed');
}
console.log('server up - warming combat 60s');
const client = await launchClient(URL);
try {
  await client.waitFor('t.diag', 60000);
  await client.waitFor('t.networkManager.isConnected()', 30000).catch((): void => console.log('warn: connect slow'));
  await new Promise((r) => setTimeout(r, 60_000));

  type Snap = { spheres?: { x: number; y: number; z: number; s: number; c: string; vis: boolean }[]; n?: number; error?: string };
  const snap = async (): Promise<Snap> => client.page.evaluate((src: string): unknown => eval(src), SNAP) as Promise<Snap>;

  const a = await snap();
  console.log(`t0: ${a.n} wireframe spheres at root`);
  await new Promise((r) => setTimeout(r, 30_000));
  const b = await snap();
  console.log(`t1: ${b.n} wireframe spheres at root`);

  const key = (s: { x: number; y: number; z: number; s: number; c: string }): string => `${s.x},${s.y},${s.z},${s.s},${s.c}`;
  const aKeys = new Map<string, number>();
  for (const s of a.spheres ?? []) { aKeys.set(key(s), (aKeys.get(key(s)) ?? 0) + 1); }
  let frozen = 0;
  const frozenList: string[] = [];
  for (const s of b.spheres ?? []) {
    const k = key(s);
    const avail = aKeys.get(k) ?? 0;
    if (avail > 0) {
      aKeys.set(k, avail - 1);
      frozen++;
      if (frozenList.length < 15) {frozenList.push(k + (s.vis ? ' vis' : ' HID'));}
    }
  }
  console.log(`FROZEN across 30s: ${frozen} / ${b.n}`);
  for (const f of frozenList) {console.log(`  ${f}`);}
  console.log(frozen > 0 ? 'VERDICT: LEAK - corpses frozen in scene' : 'VERDICT: no frozen corpses - population is live shells');
} finally {
  await closeClient(client);
  killServer();
}
