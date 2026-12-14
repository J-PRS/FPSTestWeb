/* oxlint-disable unicorn/require-post-message-target-origin -- WorkerGlobalScope postMessage has no targetOrigin param */
/** CDLOD node-error scan worker: the full measured scan is ~250ms of pure
 *  arithmetic on the heightfield bytes - brutal as a synchronous block in
 *  the match-join path (the documented 39-48ms+ join frames, up to 246ms
 *  at N=513). Runs off-thread here; the main thread renders coarse-LOD
 *  terrain for the handful of frames until results land, invisible behind
 *  the join/spawn transition. */
import { scanNodeErrors } from './hmErrScan.ts';

self.addEventListener('message', (e: MessageEvent): void => {
  const { src, N, ws, spacings, divs } = e.data as { src: Uint8ClampedArray; N: number; ws: number; spacings: number[]; divs: number };
  const r = scanNodeErrors(src, N, ws, spacings, divs);
  // Arrays are a few KB total (cols^2 bytes per level) - plain structured
  //  clone, no transfer choreography.
  (self as unknown as { postMessage(m: unknown): void }).postMessage({ errs: r.errs, cols: r.cols, texels: r.texels });
});
