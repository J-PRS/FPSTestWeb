/* oxlint-disable unicorn/require-post-message-target-origin -- WorkerGlobalScope postMessage has no targetOrigin param */
/**
 * Net worker - owns the whole transport stack (tier race, ws/wt/rtc
 * lanes, reconnect machinery) on a dedicated event loop. Why it exists:
 * Blink queues WebSocket delivery at kNormalPriority and never
 * anti-starves it - under mousedown+mousemove (an FPS's busiest input)
 * or a heavy frame, onmessage can sit 60ms+ behind render work. In here
 * nothing competes with render or input: messages are received at wire
 * speed, and the ping/pong RTT is measured on this loop's clock, so the
 * number means "network" again instead of "main-thread queue depth".
 *
 * The main thread sees a GameTransport-shaped bridge (WorkerTransport);
 * decoded events cross as plain postMessage payloads and are drained +
 * coalesced on the far side.
 */

import type { ConnectionConfig } from './WebSocketConnection.js';
import type { GameTransport } from './transport.js';
import { TieredTransport, benchTier, unbenchTiers } from './tiers.js';
import { setNetLogSink, type NetLogLevel } from './netLog.js';
import type { ServerMessage } from '../../../shared/protocol.js';
import { WIRE_TICK, WIRE_TICK_V3, WIRE_TICK_V4, WIRE_TICK_V5 } from '../../../shared/wire.js';

// Worker context - the DOM lib types `self` as Window, so cast to the
// dedicated-worker scope for the worker global APIs.
const w = self as unknown as {
  postMessage(m: unknown, transfer?: Transferable[]): void;
  addEventListener(type: string, cb: (e: MessageEvent) => void): void;
};

type Up =
  | { kind: 'up'; tier: string | undefined }
  | { kind: 'down'; code?: number; reason?: string }
  | { kind: 'err'; msg: string }
  | { kind: 'ev'; j?: ServerMessage; b?: Uint8Array; at: number }
  | { kind: 'evs'; items: { j?: ServerMessage; b?: Uint8Array; at: number }[] }
  | { kind: 'rtt'; rtt: number }
  | { kind: 'resolve'; seq: number }
  | { kind: 'ready' }
  | { kind: 'nlog'; level: NetLogLevel; name: string; msg: string; ctx?: unknown };

type Down =
  | { kind: 'init'; net?: string; losssim?: string; norotate?: string; benchWtUntil?: number }
  | { kind: 'connect'; url: string; resolve: boolean }
  | { kind: 'send'; s: string }
  | { kind: 'send'; b: Uint8Array }
  | { kind: 'disconnect' }
  | { kind: 'resolved'; seq: number; url: string | null };

const post = (m: Up): void => w.postMessage(m);

// Capture the REAL error the opaque outer ErrorEvent hides - uncaught
// exceptions and rejections inside the worker report back as text over
// the nlog relay (the browser's own 'error' event on Worker() is often
// blank for module workers).
(self as unknown as { addEventListener(t: string, cb: (e: unknown) => void): void }).addEventListener('error', (e: unknown): void => {
  const ev = e as { message?: string; filename?: string; lineno?: number; error?: { stack?: string } };
  post({ kind: 'nlog', level: 'error', name: 'NetW', msg: `self-error: ${ev.message} @ ${ev.filename}:${ev.lineno} ${ev.error?.stack ?? ''}` });
});
(self as unknown as { addEventListener(t: string, cb: (e: unknown) => void): void }).addEventListener('unhandledrejection', (e: unknown): void => {
  const r = (e as { reason?: unknown }).reason;
  post({ kind: 'nlog', level: 'error', name: 'NetW', msg: `rejection: ${r instanceof Error ? (r.stack ?? r.message) : String(r)}` });
});

// Transport logs surface in the page's Alt+Q buffer, not just the
// worker's devtools console - relay them as protocol messages. The ctx
// rides structured clone: DOM Events (WebTransportError et al.) can't
// clone and would throw INSIDE the worker - a lane death then reports
// as a crashed worker instead of a clean disconnect.
setNetLogSink((level, name, msg, ctx): void => {
  try {
    post({ kind: 'nlog', level, name, msg, ctx });
  } catch {
    post({ kind: 'nlog', level, name, msg, ctx: ctx instanceof Error ? ctx.message : String(ctx) });
  }
});

let inner: GameTransport | null = null;
let opts: { net?: string; norotate?: boolean } = {};
// ?losssim=N test instrumentation: drop N% of inbound game events before
// they cross to main. Reproduces datagram-loss conditions on any tier for
// hit-reg/net-resilience repro harnesses. Inert when the param is absent.
let lossRate = 0;
let lossBurst = false;
let lossReorder = false;
let lastBootId: number | undefined;
let connected = false;
// True once main has forwarded its first send (always 'join') - the
// worker's own ping must never race it: QUIC lanes are unordered across
// streams, so a ping landing before join gets the session closed as
// 'Expected join handshake' (the wt flap loop this gate ended).
let seated = false;
// Sends that arrive while the lane is mid-probe used to be dropped - 
// the join included, which left fresh sessions with no handshake until
// the server's join-timeout killed them (the silent half of the flap).
// Bounded FIFO flushed on connect keeps the ordering guarantee
// WebSocketConnection::KEEP_ALWAYS gave the main-thread path.
const sendQueue: (string | Uint8Array)[] = [];
const SEND_QUEUE_MAX = 64;
// --- Ping: owned here so the RTT is measured on an unstarved clock. ----
// The client's pong reply to a SERVER ping still originates on main - 
// so the server's own srvPing keeps capturing main-thread stall while
// this probe reads the clean wire number. Both samples stay meaningful.
const PING_INTERVAL = 2500;
setInterval((): void => {
  if (!connected || !seated || !inner?.connected()) {return;}
  inner.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
}, PING_INTERVAL);

/** resolveUrl is a main-thread callback (matchmaker). Bridge it as a
 *  request/response pair - the transport's reconnect path awaits it. */
let resolveSeq = 0;
const resolveWaiters = new Map<number, (url: string | null) => void>();

// --- Event batching: N inbound frames -> ONE postMessage -------------------
// postMessage cost is per-call, not per-byte - a reconnect/reclaim backlog
// delivered 338 evs and stalled main 41ms draining them one post each
// (drainMsMax). Batching every ready event into a single post collapses the
// IPC cost; a 0ms flush lands at the end of the current worker turn, so a
// trickle adds ~0 latency while a burst rides one post.
type EvItem = { j?: ServerMessage; b?: Uint8Array; at: number; lane?: 'dg' | 'rel' };
const evBatch: EvItem[] = [];
let evFlushQueued = false;
function lossyTick(item: EvItem): boolean {
  if (!item.b || item.b.length < 2) {return false;}
  const tag = item.b[1] ?? -1;
  return item.lane === 'dg' && (tag === WIRE_TICK || tag === WIRE_TICK_V3 || tag === WIRE_TICK_V4 || tag === WIRE_TICK_V5);
}
function postEv(item: EvItem): void {
  // Lane-faithful loss: only datagram tick frames drop. Reliable copies of
  // the same bytes (tick recovery, spawn echo fallback) survive because the
  // transport now stamps which lane delivered them.
  if (lossRate > 0 && item.b && item.b.length > 0) {
    const lossy = lossyTick(item);
    // Reorder mode (losssim=reorder): WT datagrams deliver UNORDERED -
    // the production tier JP plays on. Every lab test on the ws tier
    // silently eliminated reordering. Here: 30% of tick frames are
    // delayed 60-140ms, arriving stale behind newer frames already
    // applied - the out-of-order delivery pattern of a datagram lane.
    if (lossReorder && lossy) {
      if (Math.random() < 0.3) {
        const held = item;
        setTimeout(() => { evBatch.push(held); if (!evFlushQueued) { evFlushQueued = true; setTimeout(flushEvs, 0); } }, 60 + Math.random() * 80);
        return;
      }
    }
    if (lossy) {
      // Burst mode (losssim=burst): real field loss is bursty, not
      // uniform - drain stalls discard wholesale windows. Uniform 15%
      // random loss NEVER starves a 20Hz stream (0.15^20 for a 1s gap),
      // so it can't reproduce ghost divergence; 1.2s full-drop windows
      // every 8s can. Mirrors what hitch-stalls do to datagram drains.
      const drop = lossBurst
        ? (Date.now() % 8000) < 1200
        : Math.random() < lossRate;
      if (drop) {return;}
    }
  }
  evBatch.push(item);
  if (!evFlushQueued) { evFlushQueued = true; setTimeout(flushEvs, 0); }
}
function flushEvs(): void {
  evFlushQueued = false;
  const items = evBatch.splice(0);
  if (items.length === 0) {return;}
  const xfer: Transferable[] = [];
  for (const it of items) {if (it.b) {xfer.push(it.b.buffer as ArrayBuffer);}}
  w.postMessage({ kind: 'evs', items }, xfer);
}

function makeConfig(url: string, hasResolver: boolean): ConnectionConfig {
  return {
    url,
    resolveUrl: hasResolver
      ? (): Promise<string | null> => new Promise<string | null>((res): void => {
          resolveSeq += 1;
          const seq = resolveSeq;
          resolveWaiters.set(seq, res);
          post({ kind: 'resolve', seq });
          // A reply that never comes (disconnect mid-flight, a stalled
          // matchmaker) must not park the reconnect promise forever.
          setTimeout((): void => {
            if (resolveWaiters.delete(seq)) {res(null);}
          }, 10_000);
        })
      : undefined,
    onConnect: (): void => {
      connected = true;
      for (const q of sendQueue.splice(0)) {inner?.send(q);}
      post({ kind: 'up', tier: inner?.tier });
    },
    onDisconnect: (code, reason): void => { connected = false; post({ kind: 'down', code, reason }); },
    onError: (e): void => post({ kind: 'err', msg: e.message }),
    onMessage: (m): void => {
      // Server process identity: a bootId different from the last
      // gameState's means the last disconnect was a restart - benches
      // earned from that death are void (dev-watch respawn benched WT
      // for minutes every file save).
      const gs = m as { type?: string; bootId?: number };
      if (gs.type === 'gameState' && typeof gs.bootId === 'number') {
        if (lastBootId !== undefined && gs.bootId !== lastBootId) {unbenchTiers();}
        lastBootId = gs.bootId;
      }
      // Inbound 'pong' is only ever a reply to a client 'ping' - ours.
      // Consume it here: main feeds its telemetry from the rtt event
      // instead of re-measuring stamp→receipt (which would fold the
      // main-thread queue delay back into the number).
      if ((m as { type?: string }).type === 'pong') {
        const stamp = (m as { timestamp?: number }).timestamp;
        // Consume EVERY pong - they only exist as replies to our pings.
        // A stale one (arrived after the next ping went out) used to fall
        // through to main's pongReceived, which feeds the same telemetry
        // with stamp→receipt - re-polluting the clean worker RTT with
        // main-loop queue delay. now-stamp on the worker clock is the
        // honest number either way.
        if (typeof stamp === 'number') {
          post({ kind: 'rtt', rtt: Date.now() - stamp });
          return;
        }
      }
      // Server-issued RTT probe: echo from the WORKER at receipt - the
      // main-thread queue wait (triple digits under load) otherwise
      // inflates the server's RTT/bias reference. Main still needs the
      // ping for its clock sync, so it rides on tagged: pingReceived
      // skips its own echo when the worker already answered.
      if ((m as { type?: string }).type === 'ping') {
        const stamp = (m as { timestamp?: number }).timestamp;
        if (typeof stamp === 'number' && connected && inner) {
          inner.send(JSON.stringify({ type: 'pong', timestamp: stamp }));
          (m as { _we?: number })._we = 1;
        }
      }
      postEv({ j: m, at: Date.now() });
    },
    onBinaryMessage: (b, _rxAt, lane): void => {
      // Transfer, don't clone - tick frames arrive at 20Hz and run tens
      // of KB, so a per-frame structured clone was the new dominant copy.
      // Only transferable when the view owns its whole buffer; a subarray
      // view falls back to a slice so we don't detach a pooled parent.
      const buf = b.byteOffset === 0 && b.byteLength === b.buffer.byteLength
        ? b.buffer : b.slice().buffer;
      postEv({ b: new Uint8Array(buf), at: Date.now(), lane });
    },
  };
}

function disconnectAll(): void {
  connected = false;
  inner?.disconnect();
  inner = null;
  // In-flight resolves can never be answered now - fail them fast
  // instead of parking the next transport's reconnect on the timeout.
  for (const res of resolveWaiters.values()) {res(null);}
  resolveWaiters.clear();
}

function applyInit(m: Extract<Down, { kind: 'init' }>): void {
  opts = { net: m.net, norotate: m.norotate === '1' };
  const benchMs = (m.benchWtUntil ?? 0) - Date.now();
  // Main owns bench memory across worker respawns; this import arms the
  // fresh worker's local tier ladder before its first probe.
  if (benchMs > 0) {benchTier('wt', benchMs);}
  lossBurst = m.losssim === 'burst';
  lossReorder = m.losssim === 'reorder';
  lossRate = (lossBurst || lossReorder) ? 1 : Math.min(95, Math.max(0, Number(m.losssim) || 0)) / 100;
  if (lossRate > 0) {post({ kind: 'nlog', level: 'warn', name: 'NetW', msg: `losssim active: inbound drop ${(lossRate * 100).toFixed(0)}%` });}
}

w.addEventListener('message', (e: MessageEvent<Down>): void => {
  const m = e.data;
  switch (m.kind) {
    case 'init': {
      applyInit(m);
      break;
    }
    case 'connect': {
      // A lingering lane from a previous connect gets torn down here - 
      // orphan sockets are the parallel-join flood source. Queued sends
      // die with it too: they belong to the dead session, and flushing
      // them into the fresh lane lands stale frames ahead of 'join'.
      seated = false;
      connected = false;
      sendQueue.length = 0;
      if (inner) { const old = inner; inner = null; old.disconnect(); }
      inner = new TieredTransport(makeConfig(m.url, m.resolve), opts);
      inner.connect(m.url);
      break;
    }
    case 'send': {
      seated = true;
      const payload = 's' in m ? m.s : m.b;
      const ok = inner?.send(payload);
      // Only queue when NO transport exists - a TieredTransport that
      // returns false already parked the send in its own pending list,
      // and queueing here too would double-deliver on connect.
      if (ok === undefined) { sendQueue.push(payload); }
      while (sendQueue.length > SEND_QUEUE_MAX) {sendQueue.shift();}
      // A lane that reports dead without a disconnect event was the
      // contract-violation scream on main - keep it visible here.
      if (ok === false && connected) {
        post({ kind: 'nlog', level: 'warn', name: 'NetW', msg: 'inner lane dropped a send while reporting connected' });
      }
      break;
    }
    case 'disconnect': {
      disconnectAll();
      break;
    }
    case 'resolved': {
      resolveWaiters.get(m.seq)?.(m.url);
      resolveWaiters.delete(m.seq);
      break;
    }
      default: { break; }
}
});

// DedicatedWorkerGlobalScope.onmessage assignment is the actual entry - 
// keep the export so bundlers treat this as a module.
// Boot marker: posts after the whole module graph has eval'd - the main
// thread marks 'load:netWorkerReady' off it to split worker-boot from
// the transport dial in the connect chain.
post({ kind: 'ready' });

