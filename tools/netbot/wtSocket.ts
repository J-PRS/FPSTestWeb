// WebTransport client adapter for headless netbots. Speaks the same
// newline-JSON + u16-binary stream contract as WtServer.ts so cheap
// non-browser pressure clients use the production QUIC lane instead of
// TCP/WebSocket head-of-line blocking.

import { drainU16WireFrames } from '../../shared/u16WireFrames.ts';

type Duplex = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};
type Session = {
  closed: Promise<{ closeCode?: number; reason?: string }>;
  close(info?: { closeCode?: number; reason?: string }): void;
  datagrams: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
  createBidirectionalStream(): Promise<Duplex>;
  getStats?(): Promise<Record<string, unknown>>;
};
type ConnectOpts = { serverCertificateHashes?: { algorithm: 'sha-256'; value: Uint8Array }[]; limits?: { receiveWindow?: number; streamReceiveWindow?: number; sendWindow?: number; maxQueuedBytesPerSession?: number; maxQueuedBytesPerStream?: number; backpressureTimeoutMs?: number; idleTimeoutMs?: number }; log?: (event: { level: string; msg: string; data?: Record<string, unknown> }) => void };
type ConnectFn = (url: string, opts?: ConnectOpts) => Promise<unknown>;
type ToWebTransportFn = (session: unknown) => Session & { ready: Promise<void> };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class WtBotSocket {
  onopen: unknown = null;
  onmessage: unknown = null;
  onclose: unknown = null;
  onerror: unknown = null;
  readyState = 1;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private binWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private dgWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private reliableChain: Promise<void> = Promise.resolve();
  private binChain: Promise<void> = Promise.resolve();
  private statsSnap: Record<string, unknown> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;

  private constructor(private session: Session) {}

  wtStats(): Record<string, unknown> | null {
    return this.statsSnap;
  }

  private startStats(): void {
    if (!this.session.getStats) {return;}
    const sample = async (): Promise<void> => {
      try { this.statsSnap = await this.session.getStats!(); } catch { this.statsSnap = null; }
    };
    void sample();
    this.statsTimer = setInterval((): void => { void sample(); }, 5000);
    this.statsTimer.unref?.();
  }

  static async dial(wsUrl: string, opts?: { binLane?: boolean }): Promise<WtBotSocket> {
    const httpBase = wsUrl.replace(/^wss?:/, `http${wsUrl.startsWith('wss') ? 's' : ''}:`).replace(/\/ws$/, '');
    const info = await (await fetch(`${httpBase}/wthash`, { signal: AbortSignal.timeout(4000) })).json() as { enabled?: boolean; port?: number; sha256?: string };
    if (!info.enabled || !info.port || !info.sha256) {throw new Error('wt disabled');}
    const host = new URL(httpBase).hostname;
    const hash = Uint8Array.from(atob(info.sha256), (c): number => c.charCodeAt(0));
    // The dependency lives in server_bun (the production WT endpoint);
    // import it by path because this harness sits outside that package.
    const { connect, toWebTransport } = await import('../../server_bun/node_modules/@webtransport-bun/webtransport/dist/index.js') as { connect: ConnectFn; toWebTransport: ToWebTransportFn };
    // Loopback server-side probes need the real listener port even though
    // /wthash correctly advertises the public redirect port to Internet
    // clients. Normal harnesses leave this unset.
    const wtPort = Number(process.env.FPS_NETBOT_WT_PORT ?? info.port);
    const native = await connect(`https://${host}:${wtPort}`, {
      serverCertificateHashes: [{ algorithm: 'sha-256', value: hash }],
      // The tick stream is continuous server-to-client volume. Native
      // client defaults otherwise exhaust flow-control credit in tens of
      // seconds even though the consumer is keeping up - same death shape
      // as the browser interop credit cliff, but configurable here.
      limits: { receiveWindow: 64 * 1024 * 1024, streamReceiveWindow: 8 * 1024 * 1024, sendWindow: 64 * 1024 * 1024, maxQueuedBytesPerSession: 64 * 1024 * 1024, maxQueuedBytesPerStream: 8 * 1024 * 1024, backpressureTimeoutMs: 30_000, idleTimeoutMs: 180_000 },
      log: (event): void => {
        if (event.level === 'warn' || event.level === 'error') {console.log(`[wt-native ${event.level}] ${event.msg}${event.data ? ` ${JSON.stringify(event.data)}` : ''}`);}
      },
    });
    const session = toWebTransport(native);
    await session.ready;
    const sock = new WtBotSocket(session);
    // Stream order is protocol: first reliable JSON, second raw binary.
    // Omitting the second stream is the control experiment for the
    // server's datagram-tick fallback: with no binWriter server-side,
    // small ticks ride QUIC datagrams exactly as browsers did pre-binLane.
    const reliable = await session.createBidirectionalStream();
    const bin = opts?.binLane === false ? null : await session.createBidirectionalStream();
    sock.writer = reliable.writable.getWriter();
    if (bin) {sock.binWriter = bin.writable.getWriter();}
    try { sock.dgWriter = session.datagrams.writable.getWriter(); } catch { sock.dgWriter = null; }
    sock.startStats();
    void sock.pumpText(reliable);
    if (bin) {void sock.pumpBin(bin);}
    void sock.pumpDatagrams();
    session.closed.then((info): void => sock.closed(info.closeCode ?? 1006, info.reason ?? 'wt closed')).catch((error: unknown): void => {
      const detail = error instanceof Error ? `${error.name} ${error.message}` : String(error);
      sock.closed(1006, `wt closed err: ${detail}`);
    });
    return sock;
  }

  private emitMessage(data: string | ArrayBuffer): void {
    (this.onmessage as ((ev: { data: string | ArrayBuffer }) => void) | null)?.({ data });
  }

  private closed(code: number, reason: string): void {
    if (this.readyState === 3) {return;}
    this.readyState = 3;
    (this.onclose as ((ev: { code: number; reason: string }) => void) | null)?.({ code, reason });
  }

  private async pumpText(stream: Duplex): Promise<void> {
    const rr = stream.readable.getReader();
    let carry = '';
    try {
      for (;;) {
        const { done, value } = await rr.read();
        if (done) {break;}
        carry += decoder.decode(value, { stream: true });
        let nl = 0;
        while ((nl = carry.indexOf('\n')) >= 0) {
          const line = carry.slice(0, nl);
          carry = carry.slice(nl + 1);
          if (!line) {continue;}
          try {
            const m = JSON.parse(line) as { type?: string; d?: string };
            if (m.type === 'bin' && typeof m.d === 'string') {
              const bytes = Uint8Array.from(atob(m.d), (c): number => c.charCodeAt(0));
              this.emitMessage(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
              continue;
            }
          } catch { /* ordinary JSON text still goes through the normal path */ }
          this.emitMessage(line);
        }
      }
    } catch { /* closed below */ }
    this.closed(1006, 'wt reliable ended');
  }

  private async pumpBin(stream: Duplex): Promise<void> {
    const rr = stream.readable.getReader();
    let carry: Uint8Array = new Uint8Array(0);
    try {
      for (;;) {
        const { done, value } = await rr.read();
        if (done) {break;}
        const merged = new Uint8Array(carry.length + value.length);
        merged.set(carry); merged.set(value);
        carry = merged;
        const before = Array.from(carry.subarray(0, 64), (b): string => b.toString(16).padStart(2, '0')).join('');
        const drained = drainU16WireFrames(carry, (frame): void => {
          this.emitMessage(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer);
        });
        carry = drained.rest;
        if (drained.dropped > 0) {console.log(`[wt-bin-resync] dropped=${drained.dropped} carry64=${before} rest64=${Array.from(carry.subarray(0, 64), (b): string => b.toString(16).padStart(2, '0')).join('')}`);}
      }
    } catch { /* bin lane loss degrades; reliable lane owns session death */ }
  }

  private async pumpDatagrams(): Promise<void> {
    try {
      const rr = this.session.datagrams.readable.getReader();
      for (;;) {
        const { done, value } = await rr.read();
        if (done) {break;}
        const frame = new Uint8Array(value);
        // Server clock probes deliberately bypass the wire-frame envelope:
        // raw UTF-8 JSON on the datagram lane. Browsers already accept
        // that shape; the harness must too or its clock never syncs.
        if (frame[0] === 0x7B) {this.emitMessage(decoder.decode(frame));}
        else {this.emitMessage(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer);}
      }
    } catch { /* session close is reported by closed/reliable */ }
  }

  private writeReliable(text: string): void {
    const writer = this.writer;
    if (!writer) {return;}
    const bytes = encoder.encode(`${text}\n`);
    // The native facade otherwise corrupts concatenated u16 frames under
    // pipelined writes (prod evidence: zero-length frames and embedded
    // length prefixes reaching the server). Serialize explicitly rather
    // than relying on write()-call ordering.
    this.reliableChain = this.reliableChain.then(async (): Promise<void> => {
      await writer.write(bytes);
    }).catch((): void => this.closed(1006, 'wt reliable write failed'));
  }

  private writeBinFrame(data: Uint8Array): void {
    const writer = this.binWriter;
    if (!writer) {return;}
    const frame = new Uint8Array(2 + data.byteLength);
    frame[0] = data.byteLength & 0xFF; frame[1] = data.byteLength >> 8;
    frame.set(data, 2);
    this.binChain = this.binChain.then(async (): Promise<void> => {
      await writer.write(frame);
    }).catch((): void => { if (this.binWriter === writer) {this.binWriter = null;} });
  }

  sendReliableBin(data: Uint8Array): boolean {
    if (this.readyState !== 1 || !this.writer) {return false;}
    this.writeReliable(`{"type":"bin","d":"${btoa(Array.from(data, (b): string => String.fromCharCode(b)).join(''))}"}`);
    return true;
  }

  send(data: string | Uint8Array): void {
    if (this.readyState !== 1) {return;}
    if (typeof data === 'string') {
      this.writeReliable(data);
      return;
    }
    // Volatile movement/input frames are datagram-shaped truth: losing
    // one is better than blocking the next behind stream retransmission
    // or depending on the native stream writer's fragile small-write
    // batching. Discrete shot claims already use the JSON reliable lane.
    if (this.dgWriter && data.byteLength <= 1200) {
      this.dgWriter.write(data).catch((): void => { this.dgWriter = null; });
      return;
    }
    if (this.binWriter && data.byteLength <= 0xFF_FF) {
      this.writeBinFrame(data);
      return;
    }
    // Oversized/no-lane binary fallback: same base64 envelope the browser
    // and server already accept on the reliable JSON stream.
    const bin = `{"type":"bin","d":"${btoa(Array.from(data, (b): string => String.fromCharCode(b)).join(''))}"}`;
    this.writeReliable(bin);
  }

  close(): void {
    if (this.readyState === 3) {return;}
    this.readyState = 3;
    if (this.statsTimer) {clearInterval(this.statsTimer); this.statsTimer = null;}
    try { this.session.close({ closeCode: 0, reason: 'client close' }); } catch { /* already gone */ }
    (this.onclose as ((ev: { code: number; reason: string }) => void) | null)?.({ code: 1000, reason: 'client close' });
  }
}
