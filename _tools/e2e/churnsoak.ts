// Churnsoak - the join/leave leak probe. Objsoak ran fixed bots (no rig
// churn), meshstorm ran rejoins without combat. The 4.2h field session
// leaked ~2 meshes/min across constant player/bot churn. GLB rig parts
// are untagged, so a rig dispose miss hides exactly where deadAudit is
// blind. One observer client stays connected the whole time; churner
// clients join, fight briefly, and leave in cycles. Census after each
// wave - any ratchet across waves is a per-leave leak.
import { launchClient, closeClient, type LaunchedClient } from './browser.ts';
import { execSync, spawn } from 'node:child_process';
import { openSync } from 'node:fs';

const PORT = '8008';
const BASE = `http://localhost:5500/quickjoin?server=127.0.0.1:${PORT}`;
const WAVES = 8;
const CHURNERS = 3;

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
  const out = openSync('_tools/devin_scratch/churnsoak-server.log', 'a');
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

// In-page census: every mesh/sprite keyed by constructor+geo/mat+rootTag.
// No rebuild needed - runs against the preview bundle.
const CENSUS = `
(() => {
  const t = window.__test;
  const scene = (t && t.scene);
  if (!scene) { return { error: 'no scene' }; }
  const keys = {};
  let meshN = 0, spriteN = 0, objN = 0;
  scene.traverse((o) => {
    objN++;
    if (!(o.isMesh || o.isSprite)) { return; }
    if (o.isMesh) { meshN++; } else { spriteN++; }
    let root = o;
    let tag = 'self';
    while (root.parent && root.parent.type !== 'Scene') {
      root = root.parent;
      if (root.userData && root.userData.dbg && root.userData.dbg.label) { tag = root.userData.dbg.label; break; }
    }
    if (tag === 'self' && o.userData && o.userData.dbg && o.userData.dbg.label) { tag = o.userData.dbg.label; }
    const geo = o.geometry && o.geometry.type ? o.geometry.type : '-';
    const mat = o.material && o.material.type ? o.material.type : '-';
    const k = (o.isSprite ? 'Sprite' : 'Mesh') + '|' + geo + '/' + mat + '@' + tag;
    keys[k] = (keys[k] || 0) + 1;
  });
  return { keys, meshN, spriteN, objN };
})()`;

type Census = { keys?: Record<string, number>; meshN?: number; spriteN?: number; objN?: number; error?: string };

killServer();
spawnServer();
if (!(await waitServerUp(15))) {
  console.log('server never came up - aborting');
  process.exitCode = 1;
  throw new Error('server bind failed');
}
console.log(`server up - observer + ${CHURNERS} churners x ${WAVES} waves`);

const observer = await launchClient(`${BASE}&bots=4&autopilot=1&debug=1`);
const baselines = new Map<string, number>();
try {
  await observer.waitFor('t.diag', 90000);
  await observer.waitFor('t.networkManager.isConnected()', 30000).catch((): void => console.log('warn: connect slow'));
  // Warmup: let the observer's own world finish building.
  await new Promise((r) => setTimeout(r, 30_000));

  const census = async (): Promise<Census> => observer.page.evaluate((src: string): unknown => eval(src), CENSUS) as Promise<Census>;

  const c0 = await census();
  console.log(`baseline: meshes=${c0.meshN} sprites=${c0.spriteN} objs=${c0.objN}`);
  for (const [k, v] of Object.entries(c0.keys ?? {})) { baselines.set(k, v); }

  for (let wave = 1; wave <= WAVES; wave++) {
    const churners: LaunchedClient[] = [];
    for (let i = 0; i < CHURNERS; i++) {
      try {
        const cl = await launchClient(`${BASE}&bots=4&autopilot=1&name=churn${wave}_${i}`, { noReap: true });
        churners.push(cl);
      } catch (e) { console.log(`churner spawn fail w${wave}#${i}: ${String(e).slice(0, 80)}`); }
    }
    // Each churner fights in the observer's world for 40s (rig loads,
    // weapon fire, deaths), then leaves.
    await new Promise((r) => setTimeout(r, 40_000));
    for (const cl of churners) { await closeClient(cl).catch((): void => undefined); }
    // Give the observer 15s to process the leaves (playerLeft edges,
    // rig teardown), then census.
    await new Promise((r) => setTimeout(r, 15_000));
    const c = await census();
    const meshDelta = (c.meshN ?? 0) - (c0.meshN ?? 0);
    const spriteDelta = (c.spriteN ?? 0) - (c0.spriteN ?? 0);
    console.log(`wave ${wave}: meshes=${c.meshN} (+${meshDelta}) sprites=${c.spriteN} (+${spriteDelta}) objs=${c.objN}`);
    // Key-level movers vs baseline
    const movers: string[] = [];
    const seen = new Set<string>();
    for (const [k, v] of Object.entries(c.keys ?? {})) {
      seen.add(k);
      const d = v - (baselines.get(k) ?? 0);
      if (Math.abs(d) >= 4) { movers.push(`  ${k}: ${baselines.get(k) ?? 0}->${v} (${d > 0 ? '+' : ''}${d})`); }
    }
    movers.sort();
    for (const m of movers.slice(0, 12)) { console.log(m); }
  }
} finally {
  await closeClient(observer);
  killServer();
}
console.log('CHURNSOAK DONE');
