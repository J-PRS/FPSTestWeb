/** Demo stream: the rolling recorder ships 10s slices to the local
 *  server as it runs - crash-safe by construction (each POST lands a
 *  complete playable .demo on disk), no 64KB keepalive cliff at F5.
 *  A match end cuts the session so files group per game:
 *  stream_<session>_<seq>.demo. */

import type { DemoManager } from '../demo/DemoManager.js';
import { serializeDemo, serializeDemoSmooth } from '../demo/demoWriter.js';
import { registerDiag } from '../core/fxDiag.js';
import { urlParams } from '../core/params.js';

const SLICE_MS = 10_000;

let mgr: DemoManager | null = null;
let session = `g${Date.now().toString(36)}`;
let seq = 0;
let mark = 0; // recorder-time of the last shipped slice
let timer: ReturnType<typeof setInterval> | null = null;
let serializing = false;

function streamOff(): boolean {
  const off = urlParams.get('demostream');
  return off === '0' || off === 'off' || off === 'false';
}

/** Permanent cost/size census: this pump runs every 10s mid-match, so a
 *  synchronous regression reads as a periodic gameplay freeze. */
export const demoStreamStats = {
  slices: 0, inFlight: 0, lastBytes: 0, totalBytes: 0, lastWireBytes: 0, totalWireBytes: 0,
  lastExtractMs: 0, maxExtractMs: 0, lastSerializeMs: 0, maxSerializeMs: 0, lastCompressMs: 0, maxCompressMs: 0,
  lastUploadMs: 0, maxUploadMs: 0,
  recent: [] as { at: number; bytes: number; wire: number; extractMs: number; serializeMs: number; compressMs: number; uploadMs: number; ok: boolean }[],
};
// Autopilot probes are the production-validation surface: resource timing
// only sees COMPLETED uploads, exactly hiding the still-in-flight slice
// that matters during a congestion spike. Same read-only data Alt+Q gets.
if (typeof window !== 'undefined' && urlParams.has('autopilot')) {
  (window as unknown as { __demoStreamStats: typeof demoStreamStats }).__demoStreamStats = demoStreamStats;
}
registerDiag('demoStream', () => ({ demoStream: { ...demoStreamStats } }));

async function gzipBody(body: ArrayBuffer): Promise<{ wire: ArrayBuffer; gzip: boolean; ms: number }> {
  if (typeof CompressionStream === 'undefined') {return { wire: body, gzip: false, ms: 0 };}
  const c0 = performance.now();
  const stream = new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'));
  const wire = await new Response(stream).arrayBuffer();
  return { wire, gzip: true, ms: performance.now() - c0 };
}

function postSlice(endTime: number, keepalive = false): void {
  if (streamOff()) {return;}
  const m = mgr;
  if (!m || !m.coolShotMgr.serverUrl || endTime - mark < 0.5 || serializing) {return;}
  const x0 = performance.now();
  const clip = m.recorder.extractClip(mark, endTime, `stream:${session}`);
  const extractMs = performance.now() - x0;
  if (!clip) {return;}
  const uploadSeq = seq;
  seq += 1;
  mark = endTime;
  if (keepalive) {
    // Unload cannot wait for the sliced checksum - pay the sync write here
    // or the keepalive fetch may never be minted at all.
    const body = serializeDemo(clip);
    void fetch(`${m.coolShotMgr.serverUrl}/demos/stream?session=${session}&seq=${uploadSeq}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body, keepalive: true,
    }).catch((): void => undefined);
    return;
  }
  serializing = true;
  demoStreamStats.inFlight += 1;
  demoStreamStats.lastExtractMs = extractMs;
  demoStreamStats.maxExtractMs = Math.max(demoStreamStats.maxExtractMs, extractMs);
  const s0 = performance.now();
  void serializeDemoSmooth(clip).then(async (body): Promise<Response> => {
    const serializeMs = performance.now() - s0;
    demoStreamStats.lastSerializeMs = serializeMs;
    demoStreamStats.maxSerializeMs = Math.max(demoStreamStats.maxSerializeMs, serializeMs);
    demoStreamStats.slices += 1;
    demoStreamStats.lastBytes = body.byteLength;
    demoStreamStats.totalBytes += body.byteLength;
    const packed = await gzipBody(body);
    demoStreamStats.lastCompressMs = packed.ms;
    demoStreamStats.maxCompressMs = Math.max(demoStreamStats.maxCompressMs, packed.ms);
    demoStreamStats.lastWireBytes = packed.wire.byteLength;
    demoStreamStats.totalWireBytes += packed.wire.byteLength;
    const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
    if (packed.gzip) {headers['Content-Encoding'] = 'gzip';}
    const up0 = performance.now();
    const noteUpload = (ok: boolean): void => {
      const uploadMs = performance.now() - up0;
      demoStreamStats.lastUploadMs = uploadMs;
      demoStreamStats.maxUploadMs = Math.max(demoStreamStats.maxUploadMs, uploadMs);
      demoStreamStats.recent.push({ at: Date.now(), bytes: body.byteLength, wire: packed.wire.byteLength, extractMs, serializeMs, compressMs: packed.ms, uploadMs, ok });
      if (demoStreamStats.recent.length > 6) {demoStreamStats.recent.shift();}
    };
    return fetch(`${m.coolShotMgr.serverUrl}/demos/stream?session=${session}&seq=${uploadSeq}`, {
      method: 'POST',
      headers,
      body: packed.wire, keepalive,
    }).then((resp): Response => {
      noteUpload(resp.ok);
      return resp;
    }, (error: unknown): never => {
      noteUpload(false);
      throw error;
    });
  }).catch((): void => undefined).finally((): void => {
    serializing = false;
    demoStreamStats.inFlight -= 1;
  });
}

function tick(): void {
  if (!mgr || mgr.mode !== 'recording') {return;}
  postSlice(mgr.recorder.elapsedTime);
}

/** Arm the pump once demoManager exists; it idles when not recording.
 *  `?demostream=0` is the diagnostic/control arm for network attribution:
 *  recording/coolshots still run locally, only the 10s background upload
 *  pump is off. */
export function startDemoStream(m: DemoManager): void {
  mgr = m;
  if (streamOff()) {return;}
  timer ??= setInterval(tick, SLICE_MS);
}

/** Match boundary: flush the tail slice, then mint a fresh session so
 *  the next game's chunks land in new files. */
export function cutDemoStream(): void {
  if (mgr && mgr.mode === 'recording') {postSlice(mgr.recorder.elapsedTime);}
  session = `g${Date.now().toString(36)}`;
  seq = 0;
  // The new recorder buffer starts at 0s - mark tracks recorder-time,
  // not wall-time, so a reset also zeroes the slice cursor.
  mark = 0;
}

/** F5/tab-close: last slice goes keepalive - small by construction. */
/** keepalive-POST the rolling recording to /demos/upload before the tab
 *  dies - same pile the cool-shot clips land in. Lives here (not main.ts)
 *  so the fetch chain doesn't nest inside the boot .then callback. */
export function postDemoSave(dm: DemoManager): void {
  const file = dm.recorder.buildDemoFile('f5-save');
  void fetch(`${dm.coolShotMgr.serverUrl}/demos/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: serializeDemo(file),
    keepalive: true,
  }).catch((): void => undefined);
}

export function flushDemoStreamOnUnload(): void {
  if (mgr && mgr.mode === 'recording') {postSlice(mgr.recorder.elapsedTime, true);}
}
