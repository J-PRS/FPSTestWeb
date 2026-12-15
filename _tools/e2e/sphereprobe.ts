// Sphere probe - objsoak convicted a ratcheting population of untagged
// SphereGeometry/MeshBasicMaterial meshes mounted at scene root (4->68
// over 8 combat minutes). This probe connects, waits for the population
// to build, then dumps every such mesh's full identity: name, userData,
// position, scale, color, visibility - enough to name the system
// without guessing.
//
// Run: E2E_GPU=1 bun _tools/e2e/sphereprobe.ts  (spawns :8006)
import { launchClient, closeClient } from './browser.ts';
import { execSync, spawn } from 'node:child_process';
import { openSync } from 'node:fs';

const PORT = '8006';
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
  const out = openSync('_tools/devin_scratch/sphereprobe-server.log', 'a');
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

killServer();
spawnServer();
if (!(await waitServerUp(15))) {
  console.log('server never came up - aborting');
  process.exitCode = 1;
  throw new Error('server bind failed');
}
console.log('server up - 150s combat to build the population');

const client = await launchClient(URL);
client.page.on('error', (e): void => console.log(`[page-crash] ${e.message}`));

const probeEval = `
(() => {
  const t = window.__test;
  const scene = (window.__inspect && window.__inspect.scene) || (t && t.scene);
  if (!scene) { return { error: 'no scene' }; }
  const spheres = [];
  const sprites = [];
  scene.traverse((o) => {
    if (!o.parent || o.parent.type !== 'Scene') {
      // root-mounted only when parent IS the scene - matches the @self key
    }
    if (o.isMesh && o.geometry && o.geometry.type === 'SphereGeometry' && o.material && o.material.type === 'MeshBasicMaterial') {
      let root = o;
      while (root.parent && root.parent.type !== 'Scene') { root = root.parent; }
      if (root !== o) { return; } // scene-root only
      const wp = new (o.position.constructor)();
      o.getWorldPosition(wp);
      spheres.push({
        name: o.name || '',
        ud: Object.keys(o.userData || {}),
        uds: (() => { try { return JSON.stringify(o.userData).slice(0, 200); } catch { return '<circular>'; } })(),
        pos: [Math.round(wp.x), Math.round(wp.y), Math.round(wp.z)],
        scale: Math.round(o.scale.x * 100) / 100,
        vis: o.visible,
        col: o.material.color ? o.material.color.getHexString() : '?',
        op: o.material.opacity,
        map: Boolean(o.material.map),
        geoParams: o.geometry.parameters ? JSON.stringify(o.geometry.parameters) : '?',
      });
    }
    if (o.isSprite) {
      let root = o;
      while (root.parent && root.parent.type !== 'Scene') { root = root.parent; }
      if (root !== o) { return; }
      sprites.push({
        name: o.name || '',
        ud: Object.keys(o.userData || {}),
        pos: [Math.round(o.position.x), Math.round(o.position.y), Math.round(o.position.z)],
        scale: Math.round(o.scale.x * 100) / 100,
        vis: o.visible,
        col: o.material && o.material.color ? o.material.color.getHexString() : '?',
        op: o.material ? o.material.opacity : 0,
      });
    }
  });
  return { spheres, spriteCount: sprites.length, spriteSample: sprites.slice(0, 15) };
})()`;

try {
  await client.waitFor('t.diag', 60000);
  await client.waitFor('t.networkManager.isConnected()', 30000).catch((): void => console.log('warn: connect slow'));
  await new Promise((r) => setTimeout(r, 90_000));

  const r = await client.page.evaluate((src: string): unknown => {
    // eslint-disable-next-line no-eval
    return eval(src);
  }, probeEval).catch((e): { error: string } => ({ error: String(e) }));
  const res = r as { spheres?: unknown[]; spriteCount?: number; spriteSample?: unknown[]; error?: string };
  console.log(`error: ${res.error ?? "none"}
spheres at scene root: ${res.spheres?.length ?? 'err'}`);
  for (const s of (res.spheres ?? []).slice(0, 30) as Record<string, unknown>[]) {
    console.log(`  ${JSON.stringify(s)}`);
  }
  console.log(`root sprites: ${res.spriteCount} (sample):`);
  for (const s of (res.spriteSample ?? []) as Record<string, unknown>[]) {
    console.log(`  ${JSON.stringify(s)}`);
  }
} finally {
  await closeClient(client);
  killServer();
}
