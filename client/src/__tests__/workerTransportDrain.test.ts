import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ConnectionConfig } from '../networking/WebSocketConnection.js';

const tick = (seq: number): Uint8Array<ArrayBuffer> => {
  const u8 = new Uint8Array(32);
  u8[0] = 0x54; u8[1] = 0x07; // MAGIC + WIRE_TICK_V4
  new DataView(u8.buffer).setUint32(6, seq, true);
  return u8;
};

const batch = (frames: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(2 + frames.reduce((n, f) => n + 2 + f.length, 0));
  out[0] = 0x54; out[1] = 0x0D; // MAGIC + WIRE_BATCH
  let o = 2;
  for (const f of frames) {
    out[o] = f.length & 0xFF; out[o + 1] = f.length >>> 8; o += 2;
    out.set(f, o); o += f.length;
  }
  return out;
};


// WorkerTransport drain regression - coalesceTickFrames returns its input
// array unchanged when nothing coalesces, so clearing `pending` in place
// emptied the dispatch list too: EVERY event (incl. 'up') was swallowed and
// the client never sent join. drain() must swap the queue out by reference.

class FakeWorker {
  static last: FakeWorker;
  private listeners = new Map<string, ((e: never) => void)[]>();
  posted: unknown[] = [];
  terminated = false;
  constructor() { FakeWorker.last = this; }
  postMessage(m: unknown): void { this.posted.push(m); }
  terminate(): void { this.terminated = true; }
  addEventListener(type: string, fn: (e: never) => void): void {
    let l = this.listeners.get(type);
    if (!l) { l = []; this.listeners.set(type, l); }
    l.push(fn);
  }
  emit(data: unknown): void {
    for (const fn of this.listeners.get('message') ?? []) {fn({ data } as never);}
  }
}

// oxlint-disable-next-line init-declarations -- assigned later (callback/beforeEach)
// oxlint-disable-next-line typescript/consistent-type-imports -- lazy class type; typeof import() has no import type equivalent
let WorkerTransport!: typeof import('../networking/WorkerTransport.js').WorkerTransport;

function makeConfig(): ConnectionConfig {
  return {
    url: 'ws://x/ws',
    onConnect: vi.fn(),
    onDisconnect: vi.fn(),
    onMessage: vi.fn(),
    onBinaryMessage: vi.fn(),
    onError: vi.fn(),
  };
}

beforeEach(async (): Promise<void> => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', FakeWorker);
  ({ WorkerTransport } = await import('../networking/WorkerTransport.js'));
});

afterEach((): void => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const flushDrain = () => vi.advanceTimersByTime(1);

describe('WorkerTransport drain', (): void => {
  it('forwards the main-thread WT bench deadline into the fresh worker', (): void => {
    const config = makeConfig();
    const _t = new WorkerTransport(config, 123_456);
    expect(FakeWorker.last.posted[0]).toMatchObject({ kind: 'init', benchWtUntil: 123_456 });
  });

  it('dispatches an "up" event - onConnect fires (the queue-aliasing regression)', async (): Promise<void> => {
    const config = makeConfig();
    const t = new WorkerTransport(config);
    t.connect();
    FakeWorker.last.emit({ kind: 'up', tier: 'wt' });
    flushDrain();
    expect(config.onConnect).toHaveBeenCalledTimes(1);
    expect(t.connected()).toBe(true);
  });

  it('dispatches non-tick events (the path that returns the input array)', async (): Promise<void> => {
    const config = makeConfig();
    const _t = new WorkerTransport(config);
    FakeWorker.last.emit({ kind: 'ev', j: { type: 'matchNotice', text: 'hi' }, at: Date.now() });
    FakeWorker.last.emit({ kind: 'err', msg: 'boom' });
    flushDrain();
    expect(config.onMessage).toHaveBeenCalledWith({ type: 'matchNotice', text: 'hi' }, expect.any(Number));
    expect(config.onError).toHaveBeenCalledTimes(1);
  });


  it('still dispatches when ticks coalesce (the filtered-array path)', async (): Promise<void> => {
    // Coalescing needs a REAL stall - drain gap > max(100, ema*3) - and
    // >3 queued ticks. Fake timers don't fake performance.now here, so
    // the stall is produced honestly: queue the batch, busy-block the
    // main thread past the gap, then let the armed drain run.
    vi.useRealTimers();
    const spin = (ms: number): void => {
      const t = performance.now();
      while (performance.now() - t < ms) { /* busy */ }
    };
    const config = makeConfig();
    const _t2 = new WorkerTransport(config);
    FakeWorker.last.emit({ kind: 'ev', j: { type: 'chat' }, at: 0 });
    await new Promise((r): number => setTimeout(r, 5) as unknown as number); // drain 1: stamps lastDrainAt
    FakeWorker.last.emit({ kind: 'ev', b: tick(1), at: 0 });
    FakeWorker.last.emit({ kind: 'ev', b: tick(2), at: 0 });
    FakeWorker.last.emit({ kind: 'ev', b: tick(3), at: 0 });
    FakeWorker.last.emit({ kind: 'ev', b: tick(4), at: 0 });
    FakeWorker.last.emit({ kind: 'ev', j: { type: 'chat' }, at: 0 });
    spin(150); // block the armed drain past the stall bound
    await new Promise((r): number => setTimeout(r, 5) as unknown as number); // drain 2: stalled → coalesce
    expect(config.onBinaryMessage).toHaveBeenCalledTimes(1); // older ticks dropped
    expect(config.onMessage).toHaveBeenCalledWith({ type: 'chat' }, expect.any(Number));
  });

  it('drops worker events that arrive after teardown', (): void => {
    // Stall recovery replaces the whole worker facade. Without a closed
    // gate the retiring worker's last buffered events drain into the NEW
    // session after its gameState - an old respawn edge can revive a seat
    // the authority still owns as dead.
    const config = makeConfig();
    const t = new WorkerTransport(config);
    t.connect();
    t.disconnect();
    FakeWorker.last.emit({ kind: 'ev', j: { type: 'matchNotice', text: 'stale' }, at: Date.now() });
    FakeWorker.last.emit({ kind: 'down', code: 1006, reason: 'replaced' });
    flushDrain();
    expect(config.onMessage).not.toHaveBeenCalled();
    expect(config.onDisconnect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(FakeWorker.last.terminated).toBe(true);
  });

  it('flattens wire batches before the ordering queue so subframes dispatch individually', (): void => {
    const config = makeConfig();
    const _t = new WorkerTransport(config);
    FakeWorker.last.emit({ kind: 'ev', b: batch([tick(7), tick(8)]), at: 123 });
    flushDrain();
    expect(config.onBinaryMessage).toHaveBeenCalledTimes(2);
    const kinds = (config.onBinaryMessage as ReturnType<typeof vi.fn>).mock.calls.map((c): number => (c[0] as Uint8Array)[1]!);
    expect(kinds).toEqual([0x07, 0x07]);
    expect((config.onBinaryMessage as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toBe(123);
  });

  it('preserves datagram lane evidence through worker batching and wire-batch flattening', (): void => {
    const config = makeConfig();
    const _t = new WorkerTransport(config);
    FakeWorker.last.emit({ kind: 'evs', items: [{ b: tick(9), at: 123, lane: 'dg' }] });
    FakeWorker.last.emit({ kind: 'ev', b: batch([tick(10)]), at: 124, lane: 'dg' });
    flushDrain();
    const {calls} = (config.onBinaryMessage as ReturnType<typeof vi.fn>).mock;
    expect(calls.map((c): unknown => c[2])).toEqual(['dg', 'dg']);
  });

  it('time-slices a large burst at the 8ms budget and preserves order across turns', async (): Promise<void> => {
    // A ~1024-event reclaim replay used to dispatch in one macrotask at
    // exactly the rejoin moment. The drain now breaks past an 8ms budget
    // (checked per event) and continues on a new timer turn.
    // Fake timers freeze performance.now, so this needs real timers for
    // the drain chain plus a manual clock for the budget: each handler
    // advances the logical clock exactly 1ms, making the 8ms slice
    // deterministic instead of dependent on host CPU scheduling.
    vi.useRealTimers();
    let now = performance.now();
    vi.spyOn(performance, 'now').mockImplementation((): number => now);
    const spin = (ms: number): void => { now += ms; };
    const config = makeConfig();
    const seen: number[] = [];
    config.onMessage = vi.fn((j) => { spin(1); seen.push((j as unknown as { n: number }).n); });
    const _t = new WorkerTransport(config);
    for (let i = 0; i < 130; i += 1) {FakeWorker.last.emit({ kind: 'ev', j: { type: 'm', n: i }, at: 0 });}

    await new Promise((r): number => setTimeout(r, 0) as unknown as number);
    const first = (config.onMessage as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(first).toBeGreaterThanOrEqual(8);
    expect(first).toBeLessThanOrEqual(24);    // 1ms events trip the 8ms budget in the first or second check batch
    expect(first).toBeLessThan(130);          // budget tripped - not one giant task
    for (let i = 0; i < 24 && (config.onMessage as ReturnType<typeof vi.fn>).mock.calls.length < 130; i += 1) {
      await new Promise((r): number => setTimeout(r, 0) as unknown as number);
    }
    expect(config.onMessage).toHaveBeenCalledTimes(130); // carry-over turns finished it
    expect(seen).toEqual(Array.from({ length: 130 }, (_, i) => i)); // order preserved
    expect(_t.probe.drainMs1s).toBeGreaterThan(0);
    expect(_t.probe.drainMs1s).toBeLessThan(1000);
  });
});
