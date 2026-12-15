// WebTransport client adapter for headless netbots. Speaks the same
// newline-JSON + u16-binary stream contract as WtServer.ts so cheap
// non-browser pressure clients use the production QUIC lane instead of
// TCP/WebSocket head-of-line blocking.

type Duplex = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};
type Session = {
  closed: Promise<{ closeCode?: number; reason?: string }>;
  close(info?: { closeCode?: number; reason?: string }): void;
  datagrams: { readable: ReadableStream<Uint8Array> };
  createBidirectionalStream(): Promise<Duplex>;
};
type WtCtor = new (url: string, opts?: { serverCertificateHashes?: { algorithm: 'sha-256'; value: Uint8Array }[] }) => Session & { ready: Promise<void> };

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

  private constructor(private session: Session) {}

  static async dial(wsUrl: string): Promise<WtBotSocket> {
    const httpBase = wsUrl.replace(/^wss?:/, `http${wsUrl.startsWith('wss') ? 's' : ''}:`).replace(/\/ws$/, '');
    const info = await (await fetch(`${httpBase}/wthash`, { signal: AbortSignal.timeout(4000) })).json() as { enabled?: boolean; port?: number; sha256?: string };
    if (!info.enabled || !info.port || !info.sha256) {throw new Error('wt disabled');}
    const host = new URL(httpBase).hostname;
    const hash = Uint8Array.from(atob(info.sha256), (c): number => c.charCodeAt(0));
    // The dependency lives in server_bun (the production WT endpoint);
    // import it by path because this harness sits outside that package.
    const { WebTransport: WtClient } = await import('../../server_bun/node_modules/@webtransport-bun/webtransport/dist/index.js') as { WebTransport: WtCtor };
    const session = new WtClient(`https://${host}:${info.port}`, {
      serverCertificateHashes: [{ algorithm: 'sha-256', value: hash }],
    });
    await session.ready;
    const sock = new WtBotSocket(session);
    // Stream order is protocol: first reliable JSON, second raw binary.
    const reliable = await session.createBidirectionalStream();
    const bin = await session.createBidirectionalStream();
    sock.writer = reliable.writable.getWriter();
    sock.binWriter = bin.writable.getWriter();
    void sock.pumpText(reliable);
    void sock.pumpBin(bin);
    void sock.pumpDatagrams();
    session.closed.then((info): void => sock.closed(info.closeCode ?? 1006, info.reason ?? 'wt closed')).catch((): void => sock.closed(1006, 'wt closed'));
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
    let carry = new Uint8Array(0);
    try {
      for (;;) {
        const { done, value } = await rr.read();
        if (done) {break;}
        const merged = new Uint8Array(carry.length + value.length);
        merged.set(carry); merged.set(value);
        carry = merged;
        while (carry.length >= 2) {
          const n = carry[0]! | (carry[1]! << 8);
          if (carry.length < 2 + n) {break;}
          const frame = carry.subarray(2, 2 + n);
          this.emitMessage(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer);
          carry = carry.subarray(2 + n);
        }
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
        this.emitMessage(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength) as ArrayBuffer);
      }
    } catch { /* session close is reported by closed/reliable */ }
  }

  send(data: string | Uint8Array): void {
    if (this.readyState !== 1) {return;}
    if (typeof data === 'string') {
      this.writer?.write(encoder.encode(`${data}\n`)).catch((): void => this.closed(1006, 'wt reliable write failed'));
      return;
    }
    if (this.binWriter && data.byteLength <= 0xFF_FF) {
      const frame = new Uint8Array(2 + data.byteLength);
      frame[0] = data.byteLength & 0xFF; frame[1] = data.byteLength >> 8;
      frame.set(data, 2);
      this.binWriter.write(frame).catch((): void => { this.binWriter = null; });
      return;
    }
    // Oversized/no-lane binary fallback: same base64 envelope the browser
    // and server already accept on the reliable JSON stream.
    const bin = `{"type":"bin","d":"${btoa(Array.from(data, (b): string => String.fromCharCode(b)).join(''))}"}`;
    this.writer?.write(encoder.encode(`${bin}\n`)).catch((): void => this.closed(1006, 'wt reliable write failed'));
  }

  close(): void {
    if (this.readyState === 3) {return;}
    this.readyState = 3;
    try { this.session.close({ closeCode: 0, reason: 'client close' }); } catch { /* already gone */ }
    (this.onclose as ((ev: { code: number; reason: string }) => void) | null)?.({ code: 1000, reason: 'client close' });
  }
}
