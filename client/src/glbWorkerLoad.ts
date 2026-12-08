/* oxlint-disable unicorn/require-post-message-target-origin -- Worker postMessage has no targetOrigin param */
// Worker-backed GLB load - one worker, request map by id, cache slot
// compatible with loadGltfCached (same Promise<GLTF> shape). Rebuild on
// main wraps the transferred arrays - no decode cost here.
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { rebuildGltf } from './glbSer.js';
import { ChildLogger } from './core/Logger.js';

const logger = new ChildLogger('GlbW');

/** true when worker GLB loading is viable (Chrome/FF workers + vite's
 *  module-worker build). Tests/SSR have no Worker - callers fall back
 *  to the main-thread loader. */
export const glbWorkerOk = typeof Worker !== 'undefined' && typeof createImageBitmap !== 'undefined'
  && !new URLSearchParams(globalThis.location?.search ?? '').has('glbnw');

let seq = 0;
const pending = new Map<number, { res: (g: GLTF) => void; rej: (e: Error) => void; worker: Worker }>();

// Pool, not single worker: boot parses 3 class rigs + ~10 weapon rigs,
// and GLTFLoader.parseAsync calls are fully independent per request - a
// lone worker serialized ~13 decode+build blocks into one thread while
// the other cores idled (measured: the 1.6->2.6s boot span was parse
// queue depth, not single-parse cost). 4 parallel parses divide the
// wall-clock span; more buys nothing once cores saturate on a potato.
const POOL_SIZE = Math.min(4, Math.max(2, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 4) / 2)));
const pool: (Worker | null)[] = [];
let rr = 0;

function spawn(i: number): void {
  // Eager spawn at import - the workers' own module-fetch/boot hides
  // behind page load, so they're parse-ready by the first GLB call.
  const w = new Worker(new URL('./glbWorker.ts', import.meta.url), { type: 'module' });
  pool[i] = w;
  w.addEventListener('message', (e: MessageEvent): void => {
    const m = e.data as { id: number; ok: boolean; code?: string; data?: Parameters<typeof rebuildGltf>[0]; err?: string };
    const p = pending.get(m.id);
    if (!p) {return;}
    pending.delete(m.id);
    if (!m.ok || !m.data) {
      const err = new Error(m.err ?? 'glb worker parse failed') as Error & { code?: string };
      err.code = m.code ?? 'parse';
      p.rej(err);
      return;
    }
    try {
      p.res(rebuildGltf(m.data));
    } catch (error) {
      // Serialize succeeded but the rebuild can't carry the payload -
      // the caller's own loader still can: tag 'ser', never 'parse'.
      const err2 = (error instanceof Error ? error : new Error(String(error))) as Error & { code?: string };
      err2.code = 'ser';
      p.rej(err2);
    }
  });
  // A dead worker must not park its in-flight loads - cached or not,
  // a never-resolving GLTF promise hangs the caller's retry loop and
  // (on the boot path) the veil. Reject its own entries as 'ser' →
  // callers retry on the main loader; the slot respawns lazily.
  w.addEventListener('error', (e): void => {
    logger.error('glb worker error', { msg: e.message });
    for (const [id, p] of pending) {
      if (p.worker !== w) {continue;}
      const err = new Error('glb worker died') as Error & { code?: string };
      err.code = 'ser';
      p.rej(err);
      pending.delete(id);
    }
    if (pool[i] === w) {pool[i] = null;}
  });
}

if (glbWorkerOk) {for (let i = 0; i < POOL_SIZE; i += 1) {spawn(i);}}

export function loadGlbWorker(url: string): Promise<GLTF> {
  return new Promise<GLTF>((res, rej): void => {
    if (pool.every((w) => !w) && glbWorkerOk) {for (let i = 0; i < POOL_SIZE; i += 1) {if (!pool[i]) {spawn(i);}}}
    const live = pool.filter((w): w is Worker => w !== null && w !== undefined);
    if (live.length === 0) {rej(new Error('glb worker unavailable')); return;}
    seq += 1;
    const id = seq;
    rr = (rr + 1) % live.length;
    const w = live[rr]!;
    pending.set(id, { res, rej, worker: w });
    w.postMessage({ id, url });
  });
}
