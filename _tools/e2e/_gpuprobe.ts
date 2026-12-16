// GPU-pass decomposition probe - joins the live brawl with ?gpuperf,
// soaks ~60s of combat, then dumps window.__gpuPass (per-pass real GPU ms
// via disjoint timer queries) plus renderer info. Scratch probe, not a gate.
// Run: E2E_GPU=1 bun _tools/e2e/_gpuprobe.ts [seconds]
import { launchClient, closeClient } from './browser.ts';

const SECS = Number(process.argv[2] ?? 60);
const URL = process.env.ZOMBIE_URL ?? 'http://localhost:5500/quickjoin?server=127.0.0.1:8000&bots=8&autopilot=1&gpuperf=1';

const client = await launchClient(URL, { preload: "localStorage.setItem('fps-autoq','false')" });
console.log('soaking', SECS, 's');
await new Promise((r) => setTimeout(r, SECS * 1000));

const out = await client.page.evaluate(`(() => {
  const rep = typeof window.__gpuPass === 'function' ? window.__gpuPass() : null;
  const perf = typeof window.__perf === 'function' ? window.__perf() : null;
  return { passes: rep, perf };
})()`);
console.log(JSON.stringify(out, null, 1));
await closeClient(client);
