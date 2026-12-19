import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebSocketConnection } from '../networking/WebSocketConnection.js';

// Minimal fake so connect()'s listeners land on something we can drive:
// each constructed instance exposes fire(name) to emit open/close.
class FakeWS {
  static instances: FakeWS[] = [];
  static OPEN = 1; static CONNECTING = 0; static CLOSED = 3;
  binaryType = '';
  readyState = FakeWS.CONNECTING;
  sent: unknown[] = [];
  private listeners = new Map<string, ((e?: unknown) => void)[]>();
  constructor(public url: string) { FakeWS.instances.push(this); }
  addEventListener(name: string, fn: (e?: unknown) => void): void {
    const l = this.listeners.get(name) ?? []; l.push(fn); this.listeners.set(name, l);
  }
  send(d: unknown): void { this.sent.push(d); }
  close(): void { this.readyState = FakeWS.CLOSED; this.fire('close', { code: 1000, reason: '' }); }
  fire(name: string, e?: unknown): void {
    if (name === 'open') {this.readyState = FakeWS.OPEN;}
    if (name === 'close') {this.readyState = FakeWS.CLOSED;}
    for (const fn of this.listeners.get(name) ?? []) {fn(e);}
  }
}

const conn = (interval = 1000): WebSocketConnection =>
  new WebSocketConnection({ url: 'ws://x', reconnectInterval: interval });

describe('WebSocketConnection reconnect contract', (): void => {
  beforeEach((): void => {
    FakeWS.instances = [];
    vi.stubGlobal('WebSocket', FakeWS);
    vi.useFakeTimers();
  });
  afterEach((): void => { vi.useRealTimers(); vi.unstubAllGlobals(); });


  it('deliberate disconnect() never schedules a reconnect', (): void => {
    const c = conn();
    c.connect();
    FakeWS.instances[0]!.fire('open');
    c.disconnect();
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances).toHaveLength(1); // 'close' fired but no re-dial
  });

  it('a session that died before stabilizing backs off 4x (flap damper)', (): void => {
    const c = conn(1000);
    c.connect();
    const ws = FakeWS.instances[0]!;
    ws.fire('open');
    vi.advanceTimersByTime(500);            // uptime 500ms < 5s → flap
    ws.fire('close', { code: 1006, reason: '' });
    vi.advanceTimersByTime(1000);           // base interval: must NOT redial
    expect(FakeWS.instances).toHaveLength(1);
    vi.advanceTimersByTime(3000);           // 4x interval reached → redial
    expect(FakeWS.instances).toHaveLength(2);
  });

  it('a long-lived session retries at the base interval', (): void => {
    const c = conn(1000);
    c.connect();
    const ws = FakeWS.instances[0]!;
    ws.fire('open');
    vi.advanceTimersByTime(10_000);         // uptime > 5s → not a flap
    ws.fire('close', { code: 1006, reason: '' });
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances).toHaveLength(2);
  });

  it('offline queue caps at 100 and KEEP_NEWEST dedupes volatile types', (): void => {
    const c = conn();
    c.connect();                            // socket still CONNECTING → queued
    for (let i = 0; i < 60; i += 1) {c.send(JSON.stringify({ type: 'position', i }));}
    for (let i = 0; i < 60; i += 1) {c.send(JSON.stringify({ type: 'claim', i }));}
    const q = (c as unknown as { messageQueue: unknown[] }).messageQueue;
    expect(q.length).toBeLessThanOrEqual(100);
    const positions = (q as { type?: string }[]).filter((m): boolean => m.type === 'position');
    expect(positions).toHaveLength(1);      // only the freshest position kept
  });

  it('a handshake stuck in CONNECTING is closed at 10s so the retry loop keeps cycling', (): void => {
    // The zombie: a black-holed host fires no events for the OS TCP
    // timeout (~2min); each retry starves that whole window. The connect
    // timer closes the socket instead, its 'close' re-arms the loop.
    const c = conn(1000);
    c.connect();
    const ws = FakeWS.instances[0]!;
    vi.advanceTimersByTime(10_000);
    expect(ws.readyState).toBe(FakeWS.CLOSED);           // force-closed
    // Never opened → not a flap: redial at the base interval, not 4x.
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances).toHaveLength(2);            // re-dialed, not starved
  });

  it('a connect that never opened is not a flap - retries at base cadence, not 4x', (): void => {
    // The cross-restart shape: server down, every connect refused. The
    // damper exists for sessions that opened then died young (a real
    // flap loop); a refused connect consumed nothing server-side, so
    // damping it just adds 3x dead time to finding a booting server.
    const c = conn(1000);
    c.connect();
    FakeWS.instances[0]!.fire('close', { code: 1006, reason: '' });  // refused, never opened
    vi.advanceTimersByTime(1000);            // base interval → redial
    expect(FakeWS.instances).toHaveLength(2);
    // And the retry is also refused: base cadence again, no escalation.
    FakeWS.instances[1]!.fire('close', { code: 1006, reason: '' });
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances).toHaveLength(3);
  });

  it('openedAt resets per attempt - a stale open cannot measure uptime across the gap', (): void => {
    const c = conn(1000);
    c.connect();
    const ws = FakeWS.instances[0]!;
    ws.fire('open');
    vi.advanceTimersByTime(10_000);          // long stable session
    ws.fire('close', { code: 1006, reason: '' });
    vi.advanceTimersByTime(1000);            // redial (base cadence)
    expect(FakeWS.instances).toHaveLength(2);
    // The retry never opens, then closes: without per-attempt zeroing the
    // stale openedAt would read uptime as huge and skip... the damper is
    // already skipped - the pin is the OTHER direction: the retry dies
    // never-opened and must not inherit anything.
    vi.advanceTimersByTime(500);
    FakeWS.instances[1]!.fire('close', { code: 1006, reason: '' });
    vi.advanceTimersByTime(1000);            // base cadence, not 4x
    expect(FakeWS.instances).toHaveLength(3);
  });

  it('a young-session flap still earns the 4x damper after the fix', (): void => {
    // Guard against the never-opened exemption swallowing real flaps:
    // a session that DID open then died at 500ms keeps the damper.
    const c = conn(1000);
    c.connect();
    const ws = FakeWS.instances[0]!;
    ws.fire('open');
    vi.advanceTimersByTime(500);
    ws.fire('close', { code: 1006, reason: '' });
    vi.advanceTimersByTime(3999);
    expect(FakeWS.instances).toHaveLength(1);   // damped - no early redial
    vi.advanceTimersByTime(1);
    expect(FakeWS.instances).toHaveLength(2);   // 4x reached
  });

  it('an opened socket is left alone by the handshake watchdog', (): void => {
    const c = conn(1000);
    c.connect();
    const ws = FakeWS.instances[0]!;
    ws.fire('open');
    vi.advanceTimersByTime(30_000);
    expect(ws.readyState).toBe(FakeWS.OPEN);
    expect(FakeWS.instances).toHaveLength(1);
  });

  it('binary frames dedupe to the newest while queued', (): void => {
    const c = conn();
    c.connect();
    c.send(new Uint8Array([1, 2]));
    c.send(new Uint8Array([3, 4]));
    const q = (c as unknown as { messageQueue: { data: unknown }[] }).messageQueue;
    expect(q.filter((m): boolean => m.data instanceof Uint8Array)).toHaveLength(1);
  });
});
