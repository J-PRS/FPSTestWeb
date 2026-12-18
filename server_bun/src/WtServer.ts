import type { ServerWebSocket } from 'bun';
import type { WebSocketData } from './types.ts';
import { logger } from './logger.ts';
import type { GameServer } from './GameServer.ts';
import { wallNow } from './wallClock.ts';
import { WIRE_TICK, WIRE_TICK_V3, WIRE_TICK_V4, WIRE_TICK_V5, WIRE_PROJSPAWN, WIRE_PROJGONE, WIRE_PROJBOUNCE, WIRE_HIT, WIRE_JSON } from '../../shared/wire.ts';
import { drainU16WireFrames } from '../../shared/u16WireFrames.ts';

// QUIC datagrams have no fragmentation - frames past the path MTU are
// dropped wholesale (measured: 1400B datagrams → 0% delivered on
// loopback while 32B frames landed 100%; the old "47% loss" reading was
// exactly this size cliff). Only volatile seq'd frames below the cap may
// ride the datagram lane; anything else takes the reliable stream.
export const WT_MAX_DATAGRAM = 1200;
// Bursty wireless/ISP loss is correlated for seconds, while one isolated
// tick hole is already hidden by interpolation. Native QUIC loss is the
// fastest server-side signal we have; once a window proves a burst,
// duplicate superseding ticks briefly on a sub-tick timer. Exact copies
// are stale-dropped client-side, so this costs bandwidth only during the
// burst class it is meant to erase.
const TICK_DUP_MIN_LOSS_DELTA = 2;
const TICK_DUP_LOSS_PCT = 4;
const TICK_DUP_WINDOW_MS = 1000;
const TICK_DUP_HOLD_MS = 1500;
const TICK_DUP_SPACING_MS = 20;

// @webtransport-bun/webtransport is a native (napi-rs/wtransport) module.
// Loaded lazily like node-datachannel - if the native addon fails, WT is
// disabled and /ws keeps serving rather than killing the process.
type WtDuplex = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};
type WtSession = {
  readonly peer?: { ip: string; port: number };
  ready: Promise<void>;
  closed: Promise<{ closeCode?: number; reason?: string }>;
  close(info?: { closeCode?: number; reason?: string }): void;
  sendDatagram(data: Uint8Array): Promise<void>;
  incomingDatagrams(): AsyncIterable<Uint8Array>;
  incomingBidirectionalStreams: ReadableStream<WtDuplex>;
  createBidirectionalStream(): Promise<WtDuplex>;
  metricsSnapshot?(): { datagramsIn: number; datagramsOut: number; streamsActive: number; queuedBytes: number };
  /** Unstable native diagnostic boundary: live QUIC connection counters. */
  _connectionStats?(): { packetsSent?: number; packetsLost?: number; rttMs?: number; bytesSent?: number; bytesReceived?: number } | null;
};
type WtServerHandle = {
  address: { host: string; port: number };
  close(): Promise<void>;
  metricsSnapshot?(): Record<string, unknown>;
};

type WtModule = {
  __TESTING__?: {
    serverInternals(server: object): { metricsSnapshot(): Record<string, unknown> };
  };
  createServer(opts: {
    host?: string;
    port: number;
    tls: { certPem: string | Uint8Array; keyPem: string | Uint8Array; allowSelfSigned?: boolean };
    limits?: {
      idleTimeoutMs?: number;
      backpressureTimeoutMs?: number;
      [k: string]: number | undefined;
    };
    onSession(session: WtSession): void;
    log?(event: { level: 'debug' | 'info' | 'warn' | 'error'; msg: string; sessionId?: string; peerIp?: string; peerPort?: number; data?: Record<string, unknown> }): void;
  }): WtServerHandle;
};

/**
 * Socket adapter: a WT session's first bidi stream carries the reliable
 * JSON lane (newline-delimited, matching the client transport). Lane
 * route mirrors the RTC adapter: seq'd WIRE_TICK frames small enough for
 * a datagram take the unreliable lane (a superseded tick must not stall
 * the reliable stream behind it), everything else is reliable.
 * Presents the ServerWebSocket shape GameServer uses - 
 * send/close/readyState/data.
 */
export class WtSocketAdapter {
  readonly data: WebSocketData = { playerId: '', connectedAt: wallNow(), socketTransport: 'wt' };
  // The session knows its peer - a literal string put EVERY WT client in
  // one per-IP join-throttle bucket (the same bug the RTC adapter had).
  readonly remoteAddress: string;
  private open = true;
  private sawRotationClose = false;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  /** Stream-2 writer handle. Downlink writes are disabled while the
   *  native writer is unproven; retaining the handle keeps backpressure
   *  visible and the lane lifecycle explicit. */
  private binWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private reliableChain: Promise<void> = Promise.resolve();
  private chainedWriteBytes = 0;
  private dgIn = 0;
  private dgOut = 0;
  private dgSendErr = 0;
  private lastDgErrLog = 0;
  private quicSampleAt = 0;
  private quicSampleSent = 0;
  private quicSampleLost = 0;
  private tickDupUntil = 0;
  private tickDups = 0;
  private tickDupLossPct = 0;
  private encoder = new TextEncoder();
  private decoder = new TextDecoder();

  constructor(
    private session: WtSession,
    private game: GameServer,
  ) {
    this.remoteAddress = session.peer?.ip ?? 'webtransport';
    // The client's first action after connect is creating THE reliable
    // bidi stream - grab it and start pumping both lanes.
    this.acceptReliable().catch((error): void => this.die(`reliable pump: ${error instanceof Error ? error.message : error}`));
    this.pumpDatagrams().catch((error): void => { logger.warn('wt dg lane ended', { e: String(error) }); }); // session death ends the iterator
    // Every lane here rejects with E_SESSION_CLOSED when the peer drops - 
    // an unhandled rejection in the native addon's stream callbacks kills
    // the whole bun process, so each one is caught at its boundary.
    session.closed.then((info): void => {
      // 'rotation' = the client's deliberate pre-death cycle - everything
      // else close-reasoned is worth a warn; rotations whisper.
      if (info?.reason === 'rotation') { this.sawRotationClose = true; }
      const log = info?.reason === 'rotation' ? logger.info.bind(logger) : logger.warn.bind(logger);
      log('wt session.closed resolved', { code: info?.closeCode, reason: info?.reason });
      this.die(`session.closed code=${info?.closeCode ?? '?'} ${info?.reason ?? ''}`);
    }).catch((error): void => this.die(`session.closed err: ${error instanceof Error ? error.message : error}`));
  }

  private asSocket(): ServerWebSocket<WebSocketData> {
    return this as unknown as ServerWebSocket<WebSocketData>;
  }

  /** Live per-connection QUIC counters for /metrics diagnostics. Null
   *  once closed or when the native boundary does not expose them. */
  liveQuicStats(): Record<string, unknown> | null {
    if (!this.open) {return null;}
    const s = this.session._connectionStats?.();
    if (!s) {return null;}
    return {
      pid: this.data.playerId ? this.data.playerId.slice(-6) : undefined,
      peer: this.remoteAddress,
      rttMs: s.rttMs,
      packetsSent: s.packetsSent,
      packetsLost: s.packetsLost,
      lossPct: s.packetsSent ? Number((((s.packetsLost ?? 0) / s.packetsSent) * 100).toFixed(2)) : undefined,
      tickDups: this.tickDups,
      tickDupActive: wallNow() < this.tickDupUntil || undefined,
      tickDupLossPct: this.tickDupLossPct || undefined,
    };
  }

  private die(reason = 'unspecified'): void {
    if (!this.open) {return;}
    this.open = false;
    let metrics: Record<string, unknown> = {};
    try { metrics = (this.session.metricsSnapshot?.() ?? {}) as Record<string, unknown>; } catch { /* session already gone */ }
    // Age+identity convict the class: the ~100s transport death reads as
    // uniform age across victims; app-level kills land anywhere.
    // Rotation closes are the client cycling ahead of the interop death -
    // expected background noise at info, everything else is pathology.
    const death = { reason, ageS: Math.round((wallNow() - this.data.connectedAt) / 100) / 10, pid: this.data.playerId || undefined, ...metrics, appDgIn: this.dgIn, appDgOut: this.dgOut, appDgErr: this.dgSendErr };
    // The pump usually detects the death before the session.closed promise
    // resolves with its reason - deferring the log a beat lets a 'rotation'
    // close land first so deliberate cycles don't read as pathology (and
    // since they are deliberate, drop them entirely: the rotation rhythm
    // would be pure noise even at info).
    setTimeout((): void => {
      if (!this.sawRotationClose) { logger.warn('wt session died', death); }
    }, 150).unref?.();
    this.game.onClose(this.asSocket());
  }

  private async acceptReliable(): Promise<void> {
    const reader = this.session.incomingBidirectionalStreams.getReader();
    // Stream index 0 is the JSON text lane (existing contract). Any later
    // stream is the caps.binLane client opting into the raw-binary lane.
    let idx = 0;
    for (;;) {
      const { value: stream, done: streamDone } = await reader.read();
      if (streamDone || !stream) {return;}
      if (((idx += 1) - 1) === 0) {this.pumpText(stream).catch((error): void => this.die(`reliable pump: ${error instanceof Error ? error.message : error}`));}
      else {this.pumpBin(stream).catch((error): void => { logger.warn('wt bin pump died', { e: String(error) }); this.binWriter = null; });}
    }
  }

  /** Stream-2+: u16-length-prefixed client binary uplink. Downlink is
   *  deliberately disabled until the native writer proves byte-exact. */
  private async pumpBin(stream: WtDuplex): Promise<void> {
    this.binWriter = stream.writable.getWriter();
    const rr = stream.readable.getReader();
    let carry: Uint8Array = new Uint8Array(0);
    let lastResyncLog = 0;
    for (;;) {
      const { done, value } = await rr.read();
      if (done) {break;}
      const merged = new Uint8Array(carry.length + value.length);
      merged.set(carry); merged.set(value);
      carry = merged;
      const drained = drainU16WireFrames(carry, (frame): void => this.game.onMessage(this.asSocket(), frame));
      carry = drained.rest;
      if (drained.dropped > 0 && wallNow() - lastResyncLog > 1000) {
        lastResyncLog = wallNow();
        logger.warn('wt bin uplink resynced', { dropped: drained.dropped, playerId: this.data.playerId || undefined });
      }
    }
    // Bin lane ending while JSON lives degrades to base64 - don't die.
    this.binWriter = null;
  }

  private async pumpText(stream: WtDuplex): Promise<void> {
    this.writer = stream.writable.getWriter();
    // Reliable lane is newline-delimited JSON (same framing as the
    // client's WebTransportGameTransport produces).
    let carry = '';
    const rr = stream.readable.getReader();
    for (;;) {
      const { done: readDone, value } = await rr.read();
      if (readDone) {break;}
      carry += this.decoder.decode(value, { stream: true });
      // A peer that never sends '\n' grows this buffer forever - cap it.
      if (carry.length > 65_536) { this.close(1009, 'oversize frame'); return; }
      // oxlint-disable-next-line init-declarations -- assigned later
      let nl!: number;
      while ((nl = carry.indexOf('\n')) >= 0) {
        const line = carry.slice(0, nl);
        carry = carry.slice(nl + 1);
        if (line) {this.deliverLine(line);}
      }
    }
    // Reliable stream ended while the session lives - the lane is dead,
    // treat the socket as closed rather than leaving a zombie.
    this.die('reliable stream ended');
  }

  /** One newline-delimited frame. Binary frames arrive base64-wrapped
   *  (see send) - decode before the game sees them so position claims
   *  keep their binary shape. */
  private deliverLine(line: string): void {
    if (line.length > 8 && line.charCodeAt(0) === 123 && line.charCodeAt(9) === 98) {
      try {
        const m = JSON.parse(line) as { type?: string; d?: string };
        if (m?.type === 'bin' && typeof m.d === 'string') {
          this.game.onMessage(this.asSocket(), new Uint8Array(Buffer.from(m.d, 'base64')));
          return;
        }
      } catch { /* fall through to raw line */ }
    }
    this.game.onMessage(this.asSocket(), line);
  }

  private async pumpDatagrams(): Promise<void> {
    for await (const dg of this.session.incomingDatagrams()) {
      this.dgIn += 1;
      // Clock probes (ping/pong) ride datagrams as bare JSON text: the
      // reliable stream backlogs seconds deep under loss and every stamp
      // in it arrives as queue garbage - a datagram either lands fresh or
      // never lands, the only geometry clock sync can trust. Sniffed by
      // the '{' lead byte; binary wire frames never start with it.
      if (dg.length > 2 && dg[0] === 0x7B) {
        const text = Buffer.from(dg).toString('utf8');
        if (text.startsWith('{"type":"ping"') || text.startsWith('{"type":"pong"')) {
          this.game.onMessage(this.asSocket(), text);
          continue;
        }
      }
      // Feed the same binary path /ws frames take.
      this.game.onMessage(this.asSocket(), new Uint8Array(dg));
    }
  }

  get readyState(): number { return this.open ? 1 : 3; }

  // desiredSize goes negative once the writable's internal queue is
  // backlogged - report the negative magnitude as buffered bytes.
  getBufferedAmount(): number {
    // Both lanes' queues count toward the drown check - a client
    // backlogging on the bin lane alone would otherwise escape it.
    return Math.max(0, -(this.writer?.desiredSize ?? 0)) + Math.max(0, -(this.binWriter?.desiredSize ?? 0)) + this.chainedWriteBytes;
  }

  /** TICK frame sniff - the volatile seq'd state lane is the one class
   *  that may reroute transport; everything else keeps stream-1 ordering
   *  vs events (a segment beating its ballSpawn was the BALL DESYNC churn). */
  private static isTickFrame(msg: string | Uint8Array): msg is Uint8Array {
    return typeof msg !== 'string' && msg.length >= 2 && msg[0] === 0x54 &&
      (msg[1] === WIRE_TICK || msg[1] === WIRE_TICK_V3 || msg[1] === WIRE_TICK_V4 || msg[1] === WIRE_TICK_V5);
  }

  /** ConnectionManager volatile fast path: small ticks and redundant
   *  projectile-lifecycle copies bypass the reliable collect/outbox entirely.
   *  The reliable edge still rides alongside; this is path diversity,
   *  not a replacement. Returns false for frames that need the ordered path. */
  sendVolatile(msg: string | Uint8Array): boolean {
    return this.open && this.sendVolatileDatagram(msg, true);
  }

  private writeDatagram(msg: Uint8Array): void {
    this.dgOut += 1;
    this.session.sendDatagram(msg).catch((): void => {
      this.dgSendErr += 1;
      const now = wallNow();
      if (now - this.lastDgErrLog > 5000) {
        this.lastDgErrLog = now;
        logger.warn('wt datagram send rejected', { pid: this.data.playerId || undefined, n: this.dgSendErr });
      }
    });
  }

  /** Interval QUIC loss, sampled at most once/sec. Cumulative loss alone
   *  never recovers from early join noise; the delta window is the burst
   *  signal. Require two lost packets too so one isolated hole does not
   *  double tick bandwidth for no benefit. */
  private tickLossBurst(now: number): boolean {
    if (now < this.tickDupUntil) {return true;}
    if (now - this.quicSampleAt < TICK_DUP_WINDOW_MS) {return false;}
    const s = this.session._connectionStats?.();
    if (!s?.packetsSent) {return false;}
    const sent = s.packetsSent;
    const lost = s.packetsLost ?? 0;
    if (this.quicSampleAt === 0 || sent < this.quicSampleSent || lost < this.quicSampleLost) {
      this.quicSampleAt = now; this.quicSampleSent = sent; this.quicSampleLost = lost;
      return false;
    }
    const sentDelta = sent - this.quicSampleSent;
    const lostDelta = lost - this.quicSampleLost;
    this.quicSampleAt = now; this.quicSampleSent = sent; this.quicSampleLost = lost;
    if (sentDelta <= 0) {return false;}
    const pct = (lostDelta / sentDelta) * 100;
    this.tickDupLossPct = Number(pct.toFixed(1));
    if (lostDelta >= TICK_DUP_MIN_LOSS_DELTA && pct >= TICK_DUP_LOSS_PCT) {
      this.tickDupUntil = now + TICK_DUP_HOLD_MS;
      return true;
    }
    return false;
  }

  /** Application-layer loss proof: the client only nacks after a real
   *  tickSeq hole, which is seconds ahead of native QUIC loss inference
   *  on a burst edge. Arm the same short redundancy window immediately;
   *  native interval loss still decides whether severe bursts need a
   *  second spare copy. */
  noteTickNack(): void {
    this.tickDupUntil = Math.max(this.tickDupUntil, wallNow() + TICK_DUP_HOLD_MS);
  }

  /** Copy bytes before the timer: tick frames encode into a per-conn arena
   *  that the next tick reuses, so retaining the original view could send
   *  tomorrow's frame with yesterday's seq. Severe bursts get two spares;
   *  at 60% correlated loss one spare still leaves a large double-loss
   *  class, while normal single-digit loss pays only one. */
  private queueTickDuplicate(msg: Uint8Array): void {
    const copies = this.tickDupLossPct >= 15 ? 2 : 1;
    for (let n = 1; n <= copies; n += 1) {
      const copy = msg.slice();
      setTimeout((): void => {
        if (!this.open) {return;}
        this.tickDups += 1;
        this.writeDatagram(copy);
      }, TICK_DUP_SPACING_MS * n).unref?.();
    }
  }

  private sendVolatileDatagram(msg: string | Uint8Array, redundantLifecycleOK: boolean): boolean {
    const redundantCombat = redundantLifecycleOK && msg instanceof Uint8Array && (msg[1] === WIRE_PROJSPAWN || msg[1] === WIRE_PROJGONE || msg[1] === WIRE_PROJBOUNCE || msg[1] === WIRE_HIT || msg[1] === WIRE_JSON);
    const tick = WtSocketAdapter.isTickFrame(msg);
    if ((!tick && !redundantCombat) || msg.byteLength > WT_MAX_DATAGRAM) {return false;}
    this.writeDatagram(msg);
    if (tick && this.tickLossBurst(wallNow())) {this.queueTickDuplicate(msg);}
    return true;
  }

  send(msg: string | Uint8Array): number {
    if (!this.open) {return 0;}
    // Volatile seq'd tick frames use QUIC datagrams whenever they fit.
    // They are superseding state: ordered retransmission only makes a
    // lost tick arrive after it is already stale while head-of-line-
    // blocking fresher truth. The native stream interop also corrupts
    // pipelined small writes even when application-level writes are
    // serialized (prod stream-2 resync bursts), so the ordered lane is
    // not actually stronger here. Other binary (ballSeg etc.) must STAY
    // on stream 1 because its order against JSON spawn/roster events is
    // load-bearing.
    // ping/pong/srvPing on the datagram lane - see pumpDatagrams. Lossy-ordered
    // retransmission would deliver probes after they are already stale,
    // measuring queue depth into the clock instead of the wire.
    if (typeof msg === 'string' && msg.charCodeAt(0) === 0x7B
        && (msg.startsWith('{"type":"ping"') || msg.startsWith('{"type":"pong"') || msg.startsWith('{"type":"srvPing"'))
        && msg.length < WT_MAX_DATAGRAM) {
      this.writeDatagram(new Uint8Array(Buffer.from(msg, 'utf8')));
      return msg.length;
    }
    if (typeof msg !== 'string' && this.sendVolatileDatagram(msg, false)) {return msg.byteLength;}
    // Stream-2 downlink is deliberately disabled: production/browser
    // resync rows proved the native interop can still tear u16 frames
    // under backpressure. Rare oversized ticks pay the base64/HoL tax on
    // the ordered lane rather than risking a poisoned tick decode.
    if (!this.writer) {return 0;}
    // The reliable stream is newline-delimited TEXT - raw binary has no
    // '\n' and corrupts the framing (it glued onto the next JSON line and
    // ate ballSpawn messages - creatures that existed but never spawned).
    // Binary rides as base64 in a JSON envelope; the client unwraps it.
    const line = typeof msg === 'string' ? msg
      : `{"type":"bin","d":"${Buffer.from(msg).toString('base64')}"}`;
    return this.writeReliableLine(line);
  }

  /** Recovery fulls already carry one volatile copy for freshness, so
   *  their backup belongs on the ordered JSON lane whose byte order is
   *  already load-bearing for every event. */
  sendRecoveryBinary(msg: Uint8Array): boolean {
    return this.sendReliableBinary(msg);
  }

  /** Correctness-critical binary on the ordered JSON stream. Use only
   *  when ordering against JSON events is load-bearing or stream-2 is
   *  unavailable; base64 is the compatibility tax for that ordering. */
  sendReliableBinary(msg: Uint8Array): boolean {
    if (!this.writer) {return false;}
    return this.writeReliableLine(`{"type":"bin","d":"${Buffer.from(msg).toString('base64')}"}`) > 0;
  }

  private writeReliableLine(line: string): number {
    if (!this.writer) {return 0;}
    const bytes = this.encoder.encode(`${line  }\n`);
    // A rejecting reliable write is E_SESSION_CLOSED in practice - the
    // stream only fails when the session is already gone. Swallowing it
    // kept a half-dead session registered: hit confirms vanish silently
    // while the client trusts the lane. Die loud so the client reseats.
    const {writer} = this;
    this.chainedWriteBytes += bytes.byteLength;
    this.reliableChain = this.reliableChain.then(async (): Promise<void> => {
      try { await writer.write(bytes); }
      finally { this.chainedWriteBytes -= bytes.byteLength; }
    }).catch((): void => { this.die('reliable write rejected'); });
    return bytes.byteLength;
  }

  close(_code = 1000, reason = ''): void {
    // First close only: a garbage flood re-enters here per bad-frame
    // batch, and each re-entry cost a journal line PLUS a fresh Error
    // stack capture - one abuse event became hundreds of warns inside
    // milliseconds (prod 2026-12-05). The first close carries the
    // forensics; the rest are the same session dying louder.
    if (this.open) {
      logger.warn('wt close() called', { code: _code, reason, by: new Error().stack?.split('\n').slice(1, 4).join(' | ') });
    }
    try { this.session.close({ closeCode: 0, reason }); } catch { /* gone */ }
    // A locally-initiated close can't be assumed to re-enter through
    // session.closed - without die() here, kicks/idle reaps never reach
    // onClose and the player stays registered as a zombie forever.
    this.die();
  }
}

/**
 * WebTransport game endpoint - a separate QUIC/HTTP3 UDP listener sharing
 * GameServer via the socket adapter. Needs a TLS cert+key (QUIC has no
 * plaintext mode); a self-signed pair works for dev since browser clients
 * can pin `serverCertificateHashes`. Disabled when FPS_WT_PORT / cert env
 * are unset or the native addon won't load.
 */
const swallow = (err: unknown): boolean => String(err).includes('E_SESSION_CLOSED');

export class WtServer {
  private static sessionCloseGuardInstalled = false;
  private server: WtServerHandle | null = null;
  private mod: WtModule | null = null;
  private metricsTimer: ReturnType<typeof setInterval> | null = null;
  private readonly adapters = new Set<WtSocketAdapter>();

  constructor(private game: GameServer) {}

  async start(opts: { port: number; certPem: string; keyPem: string }): Promise<boolean> {
    // oxlint-disable-next-line init-declarations -- assigned later (callback/beforeEach)
    let mod!: WtModule;
    try {
      const m = await import('@webtransport-bun/webtransport');
      mod = m as unknown as WtModule;
      this.mod = mod;
      // Version in the startup line: interop bugs live in the native
      // layer, so which build a process loaded is the first forensic.
      const { readFileSync: rfSync } = await import('node:fs');
      try {
        const pj = JSON.parse(rfSync(new URL('../node_modules/@webtransport-bun/webtransport/package.json', import.meta.url), 'utf8')) as { version?: string };
        logger.info('wt addon loaded', { version: pj.version });
      } catch { /* version cosmetic only */ }
    } catch (error) {
      logger.warn('WebTransport addon unavailable - WT tier disabled', { error: (error as Error).message });
      return false;
    }
    try {
      this.server = mod.createServer({
        port: opts.port,
        tls: { certPem: opts.certPem, keyPem: opts.keyPem, allowSelfSigned: true },
        // The addon's 5s backpressure / 60s idle defaults kill live game
        // sessions with an empty-reason teardown - a slow-draining client
        // (tab throttled, box contended) eats a QUIC-level close before
        // our own lane watchdogs can name the death and degrade cleanly.
        // Our app-level idle reap (120s) and liveness probes own those
        // decisions; the QUIC layer just shouldn't pre-empt them.
        // Windows jacked 32x - convicted 2026-12-15 as the root fix for the
        // ~100s browser wt death (E_SESSION_IDLE_TIMEOUT with empty reason):
        // the default 2MiB/256KiB credit exhausted mid-session, traffic
        // stalled, and Chrome's 30s idle timeout (the min of both sides'
        // advertised timeouts, per RFC 9000) swept the starved corpse. Proof:
        // _tools/e2e/_wtdeath_exp.ts browser soak, rotation disabled, busy
        // room - +264s clean where every pre-fix session died at 90-113s.
        // Ceilings, not allocations; measured burn is ~KB/s per session.
        limits: { idleTimeoutMs: 180_000, backpressureTimeoutMs: 30_000, receiveWindow: 64 * 1024 * 1024, streamReceiveWindow: 8 * 1024 * 1024, sendWindow: 64 * 1024 * 1024 },
        onSession: (session): void => this.onSession(session),
        // The native QUIC layer knows WHY a session died (idle, backpressure,
        // path failure) and only speaks through this callback - without it
        // every death surfaced as an empty-reason E_SESSION_CLOSED. debug/info
        // are handshake noise; warn/error carry the convicting lines.
        log: (event): void => {
          // Provisional firehose (2026-12-14, wt ~100s death hunt): the
          // close cause never surfaced at warn/error - taking debug/info
          // too until the killer names itself, then re-gate to warn+.
          const data = { msg: event.msg, sessionId: event.sessionId, peer: event.peerIp, ...event.data };
          if (event.level === 'debug' || event.level === 'info') {logger.info(`wt native ${event.level}`, data); return;}
          logger[event.level]('wt native', data);
        },
      });
      // The native addon throws E_SESSION_CLOSED inside its stream-start
      // callbacks on peer drop - if any of those escape our adapter
      // catches they'd take down the whole process, so filter that one
      // known-benign code at the boundary. Anything else still crashes.
      if (!WtServer.sessionCloseGuardInstalled) {
        WtServer.sessionCloseGuardInstalled = true;
        process.on('unhandledRejection', (err): void => { if (!swallow(err)) {throw err;} });
        // The addon also throws E_SESSION_CLOSED synchronously inside
        // stream-start callbacks - that lands as uncaughtException, not a
        // rejection, so the rejection-only guard used to miss it.
        process.on('uncaughtException', (err): void => {
          if (swallow(err)) { logger.warn('WT session died mid-stream (E_SESSION_CLOSED)', {}); return; }
          // Preserve crash-on-unknown semantics - throwing from inside an
          // uncaughtException handler just recurses, so exit directly.
          logger.error('Uncaught exception', { error: String(err), stack: (err as Error).stack });
          process.exit(1);
        });
      }
      this.startMetricsLog();
      logger.info('WebTransport listening', { port: opts.port });
      return true;
    } catch (error) {
      logger.warn('WebTransport server failed to start', { error: (error as Error).message });
      return false;
    }
  }

  /** Native aggregate transport truth for /metrics. */
  metricsSnapshot(): Record<string, unknown> | undefined {
    const pub = this.server?.metricsSnapshot?.() as Record<string, unknown> | undefined;
    if (!pub || !this.server) {return pub;}
    const perConnection: Record<string, unknown>[] = [];
    for (const adapter of this.adapters) {
      const row = adapter.liveQuicStats();
      if (!row) {this.adapters.delete(adapter); continue;}
      perConnection.push(row);
    }
    if (perConnection.length > 0) {pub.quicConnections = perConnection;}
    // quinn's live-connection counters are the only server-side proof of
    // downlink loss: client seq holes alone cannot separate WiFi/ISP loss
    // from native datagram queueing. They are behind the addon's unstable
    // internals boundary because they vanish with closed sessions; expose
    // them with Live names and never let the diagnostics break the server.
    try {
      const internal = this.mod?.__TESTING__?.serverInternals(this.server).metricsSnapshot();
      if (!internal) {return pub;}
      return {
        ...pub,
        quicSessionsLive: internal.quicSessions,
        quicUdpDatagramsReceivedLive: internal.quicUdpDatagramsReceived,
        quicUdpDatagramsSentLive: internal.quicUdpDatagramsSent,
        quicDatagramFramesReceivedLive: internal.quicDatagramFramesReceived,
        quicDatagramFramesSentLive: internal.quicDatagramFramesSent,
        quicPacketsSentLive: internal.quicPacketsSent,
        quicPacketsLostLive: internal.quicPacketsLost,
      };
    } catch { return pub; }
  }

  /** Native aggregate truth for datagram loss investigations: client-side
   *  seq holes alone cannot separate network loss from transport queue
   *  eviction/backpressure. One compact line per 30s is cheap compared
   *  with the per-session death postmortem arriving only after it is too
   *  late to correlate with a live degradation. */
  private startMetricsLog(): void {
    if (this.metricsTimer) {clearInterval(this.metricsTimer);}
    this.metricsTimer = setInterval((): void => {
      const s = this.metricsSnapshot();
      if (!s) {return;}
      logger.info('wt native metrics', {
        sessions: s.sessionsActive,
        streams: s.streamsActive,
        dgIn: s.datagramsIn,
        dgOut: s.datagramsOut,
        dgDrop: s.datagramsDropped,
        dgDropTransport: s.datagramsDroppedTransportBuffer,
        dgDropQueueGlobal: s.datagramsDroppedQueueGlobal,
        dgDropQueueSession: s.datagramsDroppedQueueSession,
        dgSkipQueueFull: s.datagramsSkippedQueueFull,
        dgAsync: s.datagramSendsAsync,
        bpWait: s.backpressureWaitCount,
        bpTimeout: s.backpressureTimeoutCount,
        streamWait: s.streamWriteWaitCount,
        streamTimeout: s.streamWriteTimeoutCount,
        dgEnqueue: s.datagramEnqueueLatency,
        quicLoss: s.quicPacketsLostLive !== undefined && s.quicPacketsSentLive !== undefined
          ? `${s.quicPacketsLostLive}/${s.quicPacketsSentLive}`
          : undefined,
        quicDg: s.quicDatagramFramesSentLive !== undefined && s.quicUdpDatagramsSentLive !== undefined
          ? `${s.quicDatagramFramesSentLive}/${s.quicUdpDatagramsSentLive}`
          : undefined,
      });
    }, 30_000);
    this.metricsTimer.unref?.();
  }

  private onSession(session: WtSession): void {
    const adapter = new WtSocketAdapter(session, this.game);
    this.adapters.add(adapter);
    // Mirror onOpen semantics - the handshake still happens over the
    // reliable lane as the first JSON message, same as /ws.
    this.game.onOpen(adapter as unknown as ServerWebSocket<WebSocketData>);
  }

  async stop(): Promise<void> {
    if (this.metricsTimer) {clearInterval(this.metricsTimer); this.metricsTimer = null;}
    await this.server?.close().catch((): void => { return; });
    this.server = null;
  }
}
