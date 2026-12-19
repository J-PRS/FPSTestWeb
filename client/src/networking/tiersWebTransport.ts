import type { ConnectionConfig } from './WebSocketConnection.js';
import type { ServerMessage } from '../../../shared/protocol.js';
import type { GameTransport } from './transport.js';
import { netLogger } from './netLog.js';
import { MAGIC, WIRE_INPUTMOVE, WIRE_JETPACK, WIRE_JUMP, WIRE_POSITION, WIRE_SHOT } from '../../../shared/wireCore.js';
import { drainU16WireFrames } from '../../../shared/u16WireFrames.js';

const logger = netLogger('NetWt');

// QUIC datagrams don't fragment - anything past the path MTU (~1200B) is
// dropped ENTIRELY, so "unreliable" there means "never arrives". Small
// binary frames (position reports) are safe to send unreliably; anything
// bigger must ride the reliable stream. Matches the server's cap.
const WT_MAX_DATAGRAM = 1200;

/**
 * WebTransport tier - QUIC session, two lanes mapped to the seam:
 * datagrams carry unreliable binary (position frames), a single
 * bidirectional stream carries reliable JSON text.
 */
export class WebTransportGameTransport implements GameTransport {
  readonly tier = 'wt' as const;
  private open = false;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private dgWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  // Retained for the session's life: a GC'd stream/reader wrapper can be
  // finalized into a stream close server-side (worker GC timing made this
  // sporadic - the reliable pump then reads a reset that looks like a
  // peer kill). Only reader/writer halves being referenced is NOT enough.
  // oxlint-disable-next-line no-unused-private-class-members -- retention IS the use, see above
  private stream: WebTransportBidirectionalStream | null = null;
  // Stream-2 (caps.binLane): u16-framed raw binary, HoL-isolated from the
  // JSON lane - opened only when the server advertises it on gameState.
  private binStream: WebTransportBidirectionalStream | null = null;
  private binWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private binChain: Promise<void> = Promise.resolve();
  private reliableChain: Promise<void> = Promise.resolve();
  private rr: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private dr: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private preOpen: string[] = [];
  // Proactive session rotation: Chrome-engine QUIC stacks kill wtransport
  // sessions at 90-113s of age regardless of traffic (convicted 2026-12-14:
  // node clients identical shape survive 230s+, browser dies even in empty
  // rooms, even on the 1.0.0 nightly - the interop itself is broken, and
  // input starvation starts tens of seconds BEFORE the death detection
  // fires). Rotating at ~50s means the zombie phase never develops: the
  // reconnect after a stable >10s session is a 150ms re-probe that lands
  // back on a fresh wt session - a controlled blip instead of a dead lane.
  private rotateTimer: ReturnType<typeof setTimeout> | null = null;
  // Credit-exhaustion math after the 2026-12-15 windows fix: at the default
  // 2MiB connection window browsers died at 90-113s (~20KB/s effective burn);
  // the 32x server windows push a fully-broken refresh horizon to ~50min.
  // Rotation is now insurance, not a crutch: 5min resets credit long before
  // the worst-case horizon, rare enough that the sub-second blip is invisible.
  private static readonly ROTATE_MS = 300_000;
  private encoder = new TextEncoder();
  private decoder = new TextDecoder();

  constructor(private config: ConnectionConfig, private wt: WebTransport) {}

  connect(): void {
    const {wt} = this;
    wt.ready.then(async (): Promise<void> => {
      this.open = true;
      // Post-ready setup can stall (stream negotiation hangs with the
      // session open server-side - the join then never flushes and the
      // server kills it at its 15s join timeout, observed ~16s cadence).
      // Die early so the flap bench parks WT and the retry lands on WS.
      const setupWatch = setTimeout((): void => {
        if (!this.writer) { this.declareDead('wt setup stall'); this.closeSessionOrdered(); }
      }, 8000);
      try {
      // Reliable JSON lane: one bidi stream, newline-delimited frames.
      const stream = await wt.createBidirectionalStream();
      this.stream = stream;
      this.writer = stream.writable.getWriter();
      // Datagram uplink is an optimization - a session whose writable is
      // unavailable still works fully reliable.
      try { this.dgWriter = wt.datagrams.writable?.getWriter() ?? null; } catch { this.dgWriter = null; }
      this.rr = stream.readable.getReader();
      this.dr = wt.datagrams.readable.getReader();
      // oxlint-disable-next-line promise/no-nesting -- fire-and-forget pumps, self-catching
      this.pumpReliable(this.rr).catch((): void => { /* belt for the suspenders */ });
      // oxlint-disable-next-line promise/no-nesting -- ditto
      this.pumpDatagrams(this.dr).catch((): void => { /* ditto */ });
      for (const d of this.preOpen) {this.flushDatagram(d);}
      this.preOpen.length = 0;
      this.config.onConnect?.();
      // Jitter +-5s so a room of simultaneous joins doesn't rotate in lockstep.
      // ?norotate=1 opts out - the interop-death experiments need the
      // unmitigated baseline to measure against (rotation would mask the
      // 90-113s death window at 50s).
      if (noRotatePin) {return;}
      const jitter = (Math.random() - 0.5) * 30_000;
      this.rotateTimer = setTimeout((): void => {
        if (!this.open) {return;}
        logger.warn('wt proactive rotation - fresh session before the ~100s interop death');
        // Distinct close reason: the server's wt-death warn can class
        // rotation closes apart from real pathology instead of every
        // 50s cycling looking like a kill.
        this.closeSessionOrdered({ closeCode: 1, reason: 'rotation' });
        this.declareDead('proactive rotation');
      }, WebTransportGameTransport.ROTATE_MS + jitter);
      return;
      } finally { clearTimeout(setupWatch); }
    }).catch((error): void => {
      logger.warn(`wt connect failed mid-setup: ${error instanceof Error ? `${error.name} ${error.message}` : String(error)}`);
      this.config.onError?.(error instanceof Error ? error : new Error(String(error)));
      this.config.onDisconnect?.(1006, 'webtransport failed');
    });
    // wt.closed REJECTS on abnormal close - an unhandled rejection for
    // every failed probe (the log-spam bug). Rejection = closed.
    wt.closed.then(
      (): void => this.declareDead('webtransport closed'),
      (error): void => this.declareDead(`webtransport closed: ${error instanceof Error ? `${error.name} ${error.message}` : String(error)}`),
    ).catch((): void => undefined);
  }

  /** The one place a dead lane becomes a disconnect event - EVERY death
   *  detector (wt.closed, either pump ending, a pathological carry, a
   *  reset stream) must land here. The old pump path called disconnect()
   *  directly, which sets open=false WITHOUT onDisconnect - so
   *  TieredTransport never learned the lane died, never reprobed, and
   *  the session just black-holed sends forever. */
  private declareDead(reason: string): void {
    if (!this.open) {return;} // first detector wins; deliberate disconnect() leaves open=false
    logger.warn(`wt declareDead: ${reason}`);
    this.open = false;
    if (this.rotateTimer) { clearTimeout(this.rotateTimer); this.rotateTimer = null; }
    this.config.onDisconnect?.(1006, reason);
  }

  private async pumpReliable(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    // JSON frames arrive newline-delimited over the reliable stream.
    let carry = '';
    try {
      for (;;) {
      const { done, value } = await reader.read();
      // Reliable lane ended while the session was expected live - same
      // verdict as wt.closed: dead, reconnect.
      if (done) { this.declareDead('wt reliable stream ended'); return; }
      carry += this.decoder.decode(value, { stream: true });
      // Bound a pathological never-terminated line - but 64K was too
      // tight: a full map gameState (or a 'bin'-wrapped segment burst)
      // legitimately exceeds it. 4MB keeps the guard without killing
      // real frames.
      if (carry.length > 4 * 1024 * 1024) { this.declareDead('wt line overflow'); this.closeSessionOrdered(); return; }
      let nl = 0;
      while ((nl = carry.indexOf('\n')) >= 0) {
        const line = carry.slice(0, nl);
        carry = carry.slice(nl + 1);
        if (line) {this.dispatchLine(line);}
      }
      }
    } catch (error) { this.declareDead(`wt reliable stream reset: ${error instanceof Error ? `${error.name} ${error.message}` : String(error)}`); }
  }

  // One complete JSON frame from the reliable stream. The server wraps
  // reliable-binary frames in a JSON envelope - the stream is text-framed
  // so raw bytes would corrupt it (how ball segments arrive on wt).
  private dispatchLine(line: string): void {
    // oxlint-disable-next-line init-declarations -- assigned later (callback/beforeEach)
    let m: ServerMessage | { type: 'bin'; d: string };
    try { m = JSON.parse(line); } catch { return; /* malformed */ }
    if (m.type === 'gameState') { logger.info(`BINPROBE gameState caps=${JSON.stringify((m as { caps?: unknown }).caps)}`); }
    if (m.type === 'gameState' && (m as { caps?: { binLane?: number } }).caps?.binLane && !this.binStream) {
      this.wantBinLane = true;
      this.openBinLane().catch((): void => { /* openBinLane catches internally */ });
    }
    if (m.type === 'bin' && typeof (m as { d?: string }).d === 'string') {
      this.config.onBinaryMessage?.(Uint8Array.from(atob((m as { d: string }).d), (c): number => c.charCodeAt(0)), undefined, 'rel');
    } else {
      this.config.onMessage?.(m as ServerMessage);
    }
  }

  private async openBinLane(): Promise<void> {
    logger.info('BINPROBE openBinLane firing');
    try {
      // createBidirectionalStream can hang pending under stream-limit
      // backpressure - without a timeout the lane silently never opens
      // and ticks stay on the ~33%-loss datagram lane forever. The losing
      // promise still resolves LATER: the orphan stream arrives server-side,
      // gets pumpBin'd, rebinds the downlink binWriter onto a stream nobody
      // reads, and the flow-control stall kills the session at the 30s
      // backpressure timeout. Close the latecomer instead.
      const creating = this.wt.createBidirectionalStream();
      const stream = await Promise.race([
        creating,
        new Promise<never>((_res, rej): void => { setTimeout((): void => rej(new Error('binLane open timeout')), 2000); }),
      ]).catch((error): never => {
        const reapLate = async (): Promise<void> => {
          try {
            const orphan = await creating;
            try { await orphan.readable.cancel(); } catch { /* already gone */ }
            try { await orphan.writable.close(); } catch { /* already gone */ }
          } catch { /* creation never resolved */ }
        };
        void reapLate();
        throw error;
      });
      // A second stream could have been opened by a later gameState
      // (resync replays the caps) - keep the first, drop the extra.
      if (this.binStream) { stream.readable.cancel().catch((): void => { return; }); stream.writable.close().catch((): void => { return; }); return; }
      this.binStream = stream;
      this.binWriter = stream.writable.getWriter();
      logger.info('wt bin lane open');
      const rr = stream.readable.getReader();
      let carry: Uint8Array = new Uint8Array(0);
      let lastResyncLog = 0;
      for (;;) {
        const { done, value } = await rr.read();
        if (done) {break;}
        const merged = new Uint8Array(carry.length + value.length);
        merged.set(carry); merged.set(value);
        carry = merged;
        const drained = drainU16WireFrames(carry, (frame): void => this.config.onBinaryMessage?.(frame, undefined, 'rel'));
        carry = drained.rest;
        if (drained.dropped > 0 && performance.now() - lastResyncLog > 1000) {
          lastResyncLog = performance.now();
          logger.warn(`wt bin lane resynced after ${drained.dropped} corrupt bytes`);
        }
      }
    } catch { /* lane reset */ }
    // Bin lane dying degrades to base64 on stream 1 - never kills the
    // session (same rule as the datagram lane). But WITHOUT it the tick
    // feed falls back to the datagram lane's measured ~33% seq loss, so
    // a failed/dead lane is worth retrying while the session lives.
    const wasUp = this.binStream !== null;
    this.binStream = null;
    this.binWriter = null;
    // A deliberate teardown (rotation, session death) ends every lane as
    // part of the close - warning there reads as pathology in the soak
    // evidence when it's the close working as designed.
    if ((wasUp || this.wantBinLane) && this.open) {
      logger.warn('wt bin lane ended - reopening');
      this.retryBinLane(500);
    }
  }

  /** Delayed bin-lane reopen - openBinLane self-catches, the .catch is
   *  lint-honesty for the floating promise. */
  private retryBinLane(delayMs: number): void {
    setTimeout((): void => {
      if (this.open && this.wantBinLane && !this.binStream) {
        this.openBinLane().catch((): void => { /* internally caught */ });
      }
    }, delayMs);
  }

  private wantBinLane = false;

  private async pumpDatagrams(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) { break; }
        // Clock probes ride this lane as bare JSON text (server-side
        // sniff in WtServer): the reliable stream backlogs seconds deep
        // under loss and every ping/pong stamp in it arrives as queue
        // garbage - a datagram either lands fresh or never lands, which
        // is the only geometry clock sync can trust.
        if (value.length > 2 && value[0] === 0x7B) {
          try {
            const jm = JSON.parse(new TextDecoder().decode(value)) as { _dg?: number };
            jm._dg = 1; // lane evidence for the clock forensics
            this.config.onMessage?.(jm as never);
            continue;
          } catch { /* not control JSON - fall through as binary */ }
        }
        this.config.onBinaryMessage?.(value, undefined, 'dg');
      }
    } catch { /* lane reset */ }
    // The datagram lane is an optimization - its death degrades the
    // session to reliable-only, it must not kill the connection (a
    // dead lane declared the whole session dead, flapping reconnects
    // every few seconds and desyncing remotes by hundreds of meters).
    // Real session death is owned by wt.closed and the reliable pump.
    this.dgWriter = null;
    // Same deliberate-teardown rule as the bin lane: a closing session
    // ends every pump - that is the close working, not a degradation.
    if (this.open) {logger.warn('wt datagram lane ended - degrading to reliable-only');}
  }

  /** Binary lane routing. Returns false when the frame must fall back to
   *  the reliable JSON/base64 lane. Volatile movement prefers datagrams,
   *  but every fifth frame takes the reliable binary lane instead: a
   *  datagram blackhole then degrades to sparse truth instead of the
   *  server going uplink-blind for seconds. Discrete shots use the binary
   *  reliable lane too - the JSON lane carries bulky gameState/chat bursts
   *  and delayed shot echoes by hundreds of ms after room joins. */
  private writeBinStream(data: Uint8Array): boolean {
    if (!this.binWriter || data.byteLength > 0xFF_FF) {return false;}
    // One concatenated write - a shared u16 scratch can be
    // overwritten before the earlier write() flushes (see WtServer).
    const frame = new Uint8Array(2 + data.byteLength);
    frame[0] = data.byteLength & 0xFF; frame[1] = data.byteLength >> 8;
    frame.set(data, 2);
    // Serialize explicitly: the native interop has already proven it can
    // tear pipelined u16 frames under backpressure even though Web Streams
    // should queue them. Dead writer -> drop it and reopen so uplink frames
    // reroute to the datagram/base64 fallback instead of vanishing.
    const writer = this.binWriter;
    this.binChain = this.binChain.then(async (): Promise<void> => {
      await writer.write(frame);
    }).catch((): void => {
      if (this.binWriter === writer) {
        this.binWriter = null;
        this.binStream = null;
        if (this.open && this.wantBinLane) {this.retryBinLane(300);}
      }
    });
    return true;
  }

  private writeDatagram(data: Uint8Array): boolean {
    if (!this.dgWriter || data.byteLength > WT_MAX_DATAGRAM) {return false;}
    this.dgWriter.write(data).catch((): void => { return; });
    return true;
  }

  private sendShotBinary(data: Uint8Array): boolean {
    // Discrete fire truth gets path diversity, not either/or: the
    // reliable copy survives datagram loss while the datagram copy
    // bypasses reliable retransmission/HoL delay. shotId dedupe makes
    // the double admission a no-op server-side.
    const reliable = this.writeBinStream(data);
    const volatile = this.writeDatagram(data);
    return reliable || volatile;
  }

  private moveFrame = 0;
  private sendVolatileMoveBinary(data: Uint8Array): boolean {
    this.moveFrame = (this.moveFrame + 1) % 5;
    if (this.moveFrame === 0 && this.writeBinStream(data)) {return true;}
    return this.writeDatagram(data) || this.writeBinStream(data);
  }

  private sendInputMoveBinary(data: Uint8Array): boolean {
    // Input edges are change-only EVENTS, not superseding state: a lost
    // edge leaves the server shadow free-running stale input until the
    // inputSync watermark notices (~3 reports + resend RTT of wrong-input
    // simulation, paid as corrections). They are rare and tiny, so they
    // get the shot-evidence treatment: datagram for speed, reliable copy
    // (bin stream or base64 fallback) for the guarantee. The server seq
    // gate dedupes the double admission.
    const reliable = this.sendReliableBinary(data);
    const volatile = this.writeDatagram(data);
    return reliable || volatile;
  }

  private sendBinary(data: Uint8Array): boolean {
    const wireType = data.length > 1 && data[0] === MAGIC ? data[1] : -1;
    if (wireType === WIRE_SHOT) {return this.sendShotBinary(data);}
    if (wireType === WIRE_INPUTMOVE) {return this.sendInputMoveBinary(data);}
    const volatileMove = wireType === WIRE_POSITION || wireType === WIRE_JUMP || wireType === WIRE_JETPACK;
    if (volatileMove) {return this.sendVolatileMoveBinary(data);}
    return this.writeBinStream(data) || this.writeDatagram(data);
  }

  /** Evidence copy that must survive datagram loss. Prefer the raw binary
   *  stream; older servers still accept the base64 binary envelope on the
   *  reliable JSON stream, so the guarantee does not depend on caps.binLane. */
  sendReliableBinary(data: Uint8Array): boolean {
    if (!this.open) {return false;}
    if (this.writeBinStream(data)) {return true;}
    const payload = `{"type":"bin","d":"${btoa(Array.from(data, (b): string => String.fromCharCode(b)).join(''))}"}`;
    if (!this.writer) {return false;}
    this.flushDatagram(payload);
    return true;
  }

  send(data: string | Uint8Array): boolean {
    // The tier transport flushes its parked join via send() right after
    // t.connect() - before wt.ready resolves. Returning false DROPS it:
    // the server's first frame then becomes 'ready' → 'pre-join frame
    // rejected' → session kills itself on every dial. Strings park in
    // preOpen (joins/control must wait, not drop); binary stays volatile - 
    // superseding state, the join is never binary.
    if (!this.open) {
      if (typeof data === 'string' && this.preOpen.length < 100) {this.preOpen.push(data);}
      return true;
    }
    if (data instanceof Uint8Array && this.sendBinary(data)) {return true;}
    // ping/pong on the datagram lane - see the inbound sniff below. A
    // lost probe just skips one sample; a backlogged one poisons the clock.
    if (typeof data === 'string' && data.charCodeAt(0) === 0x7B && this.dgWriter
        && (data.startsWith('{"type":"ping"') || data.startsWith('{"type":"pong"'))) {
      this.dgWriter.write(this.encoder.encode(data)).catch((): void => { return; });
      return true;
    }
    // Binary must be enveloped too - decoding arbitrary bytes as UTF-8
    // mangled them before this ever worked.
    const payload = typeof data === 'string' ? data
      : `{"type":"bin","d":"${btoa(Array.from(data, (b): string => String.fromCharCode(b)).join(''))}"}`;
    // onConnect fires only after the stream is live, but a same-tick send
    // can still race the writer assignment - hold those briefly.
    if (!this.writer) { this.preOpen.push(payload); return true; }
    this.flushDatagram(payload);
    return true;
  }

  // A write can outlive the session - teardown rejects it; that's a
  // normal close, not an error.
  private flushDatagram(payload: string): void {
    const {writer} = this;
    if (!writer) {return;}
    const bytes = this.encoder.encode(`${payload  }\n`);
    this.reliableChain = this.reliableChain.then(async (): Promise<void> => {
      await writer.write(bytes);
    }).catch((error): void => {
      logger.warn(`wt reliable write failed: ${error instanceof Error ? `${error.name} ${error.message}` : String(error)}`);
    });
  }

  connected(): boolean { return this.open; }
  /** Chromium SIGSEGVs the renderer when wt.close() lands in the same
   *  task as in-flight stream writes (the libp2p#3699 shape - every
   *  headless-probe frame-detach correlated with a session teardown,
   *  zero on WS). The documented non-crash matrix: drain the writers
   *  first, close the session in a later task. Drains are bounded -
   *  close() can hang on a half-dead session, and the point is the task
   *  separation, not the ack. */
  private closeSessionOrdered(info?: { closeCode: number; reason: string }): void {
    const { wt } = this;
    const halves = [this.writer, this.dgWriter, this.binWriter]
      .filter((w): w is WritableStreamDefaultWriter<Uint8Array> => w !== null);
    const closeWt = (): void => {
      setTimeout((): void => {
        try { if (info) {wt.close(info);} else {wt.close();} } catch { /* already gone */ }
      }, 0);
    };
    if (halves.length === 0) { closeWt(); return; }
    const drain = (w: WritableStreamDefaultWriter<Uint8Array>): Promise<unknown> =>
      Promise.race([w.close().catch((): void => undefined), new Promise((r): NodeJS.Timeout => setTimeout(r, 250))]);
    // drain() can't reject (the race swallows it) - the trailing catch is
    // belt for the suspenders, same as the pumps above.
    Promise.all(halves.map(drain)).then(closeWt).catch((): void => undefined);
  }

  /** Deliberate teardown ONLY - losing probe / NetworkManager shutdown.
   *  Internal failures must use declareDead() so the tier manager learns
   *  the lane died and reprobes. */
  disconnect(): void {
    this.open = false;
    if (this.rotateTimer) { clearTimeout(this.rotateTimer); this.rotateTimer = null; }
    this.wantBinLane = false;
    this.closeSessionOrdered();
    this.stream = null; this.rr = null; this.dr = null; this.binStream = null; this.binWriter = null;
  }
}

// Dev pin (?norotate=1 via TierOpts): the worker can't read window.location,
// so the pin rides the init message like ?net does. Module scope is honest
// here - the worker process hosts exactly one game connection.
let noRotatePin = false;

/** Failure class of the most recent probe: true when the /wthash fetch
 *  itself never completed - the SERVER is unreachable, so the probe
 *  learned nothing about the WT tier. tiers.ts reads this to keep the
 *  miss cache for real WT verdicts only: without the distinction, every
 *  retry across a server restart re-caches the miss and the reconnect
 *  that finally lands skips the probe entirely - a permanent silent
 *  downgrade to WS despite a healthy WT tier. */
let lastProbeUnreachable = false;
export function wtProbeUnreachable(): boolean { return lastProbeUnreachable; }

function fmtErr(err: unknown): string { return err instanceof Error ? err.message : String(err); }

/** The /wthash ask, classified: a fetch that never completes means the
 *  SERVER is down (nothing learned about WT - the flag tiers.ts reads);
 *  any answer at all is a real verdict, even a negative one. Bounded - a
 *  flapping tunnel left this fetch hanging forever, which stalled the
 *  whole re-probe and the session never recovered. */
async function fetchWtHash(httpBase: string): Promise<{ enabled?: boolean; port?: number; sha256?: string } | null> {
  try {
    return await (await fetch(`${httpBase}/wthash`, { signal: AbortSignal.timeout(4000) })).json();
  } catch (error) {
    // The retry loop will be back in a second, and caching this as a WT
    // miss would blind the probe for 30s past the server's return.
    lastProbeUnreachable = true;
    logger.warn('wt wthash unreachable - server down, not a tier verdict', { err: fmtErr(error) });
    return null;
  }
}

export async function tryWebTransport(config: ConnectionConfig, opts?: { norotate?: boolean; handshakeMs?: number }): Promise<GameTransport | null> {
  if (opts?.norotate) {noRotatePin = true;}
  if (typeof WebTransport === 'undefined') {return null;}
  // WT runs on its own QUIC port - ask /wthash (plain HTTP on the WS port)
  // for the port + the cert's DER SHA-256 so self-signed dev certs pin
  // without a CA install. Absent/disabled → no tier.
  lastProbeUnreachable = false;
  try {
    const httpBase = config.url.replace(/^wss?:/, `http${  config.url.startsWith('wss') ? 's' : ''  }:`).replace(/\/ws$/, '');
    const info = await fetchWtHash(httpBase);
    // Null means unreachable (flag set inside, already logged) - fall out
    // silently rather than double-logging as a negative verdict.
    if (!info) {return null;}
    if (!info.enabled || !info.port || !info.sha256) { logger.warn('wt wthash not enabled'); return null; }
    // WT needs a direct UDP path to host:port. Through any forward proxy
    // (quick tunnel, CDN) HTTPS rides :443 but the QUIC port is never
    // forwarded - probing it burns the 3s timeout AND churns the WS lane
    // on every reconnect. A 443 origin advertising a different wt port
    // means the only reachable wt is one sharing 443.
    const basePort = new URL(httpBase).port || '443';
    if (basePort === '443' && String(info.port) !== '443') {return null;}
    // Chrome resolves `localhost` to ::1 but the QUIC listener is IPv4 - 
    // normalized here (the pvptest adapter does the same) or loopback WT
    // dies with ERR_CONNECTION_RESET before the handshake starts.
    const rawHost = new URL(httpBase).hostname;
    const host = rawHost === 'localhost' ? '127.0.0.1' : rawHost;
    const hashBytes = Uint8Array.from(atob(info.sha256), (c): number => c.charCodeAt(0));
    const wt = new WebTransport(`https://${host}:${info.port}`, {
      serverCertificateHashes: [{ algorithm: 'sha-256', value: hashBytes }],
    });
    // Failed probes leave wt.closed rejected with no subscriber - 
    // unhandledrejection noise. Swallow it here; the winning session's
    // close is handled by WebTransportGameTransport's own subscription.
    wt.closed.catch((): void => { return; });
    try {
      // The probe IS the session - don't handshake twice. Cap must cover a
      // COLD first handshake (~2.5-3.2s measured: no resumption ticket +
      // self-signed cert path); warm dials resume 0-RTT in ~200ms.
      // 4.5s covers a cold loopback dial but not a real 250ms+ link: the
      // handshake is 2+ round trips before loss, so high-latency players
      // could never reach WT at all. Pinned measurement passes more.
      await Promise.race([wt.ready, new Promise((_, rej): NodeJS.Timeout => setTimeout(rej, opts?.handshakeMs ?? 4500))]);
    } catch (error) {
      // A losing probe otherwise leaks a pending session (Chrome caps at
      // 64 - reconnects exhausted it before the miss cache existed).
      wt.close();
      logger.warn('wt handshake probe failed', { err: fmtErr(error) });
      return null;
    }
    return new WebTransportGameTransport(config, wt);
  } catch (error) {
    logger.warn('wt probe setup failed', { err: fmtErr(error) });
    return null;
  }
}

