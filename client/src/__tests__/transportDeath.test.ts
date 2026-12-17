import { describe, it, expect, vi } from 'vitest';
import type { ConnectionConfig } from '../networking/WebSocketConnection.js';
import { WebTransportGameTransport } from '../networking/tiersWebTransport.js';
import { MAGIC, WIRE_POSITION, WIRE_SHOT } from '../../../shared/wireCore.js';

// Transport death contract - the 64KB-carry silent-death bug: a lane must
// NEVER go dead without first firing onDisconnect. If it does, the tier
// manager never reprobes and sends black-hole forever.
//
// Fake WebTransport: controllable streams + closed promise so each death
// mode can be driven deterministically.

function makeStream() {
  const box = { ctrl: undefined as unknown as ReadableStreamDefaultController<Uint8Array> };
  const readable = new ReadableStream<Uint8Array>({ start: (c): void => { box.ctrl = c; } });
  const writable = new WritableStream<Uint8Array>({ write: (): Promise<void> => Promise.resolve() });
  return { readable, writable, ctrl: box.ctrl };
}

function fakeWt() {
  const gate = { res: undefined as unknown as () => void, rej: undefined as unknown as (e: unknown) => void };
  const closed = new Promise<void>((res, rej): void => { gate.res = res; gate.rej = rej; });
  const closeResolve = gate.res, closeReject = gate.rej;
  const stream = makeStream();
  const dgrams = makeStream();
  const wt = {
    ready: Promise.resolve(),
    closed,
    createBidirectionalStream: async () => ({ writable: stream.writable, readable: stream.readable }),
    datagrams: { readable: dgrams.readable },
    close: vi.fn((): void => { closeResolve(); }),
  };
  return { wt: wt as unknown as WebTransport, stream, dgrams, closeResolve, closeReject };
}

function makeConfig(): ConnectionConfig {
  const cfg: ConnectionConfig = {
    url: 'ws://x/ws',
    onConnect: vi.fn(),
    onDisconnect: vi.fn(),
    onMessage: vi.fn(),
    onBinaryMessage: vi.fn(),
    onError: vi.fn(),
  };
  return cfg;
}

async function connectWt() {
  const { wt, stream, dgrams, closeResolve, closeReject } = fakeWt();
  const config = makeConfig();
  const t = new WebTransportGameTransport(config, wt);
  t.connect();
  await vi.waitFor((): void => expect(config.onConnect).toHaveBeenCalled());
  return { t, config, stream, dgrams, closeResolve, closeReject };
}

const flush = (): Promise<void> => new Promise<void>((r): NodeJS.Timeout => setTimeout(r, 0));

describe('WebTransport lane-death contract', (): void => {
  it('reliable stream ending mid-session declares dead', async (): Promise<void> => {
    const { t, config, stream } = await connectWt();
    stream.ctrl.close(); // server ended the bidi stream without closing the session
    await flush();
    expect(config.onDisconnect).toHaveBeenCalledWith(1006, 'wt reliable stream ended');
    expect(t.connected()).toBe(false);
  });

  it('a legit oversized frame no longer silently disconnects - it declares dead', async (): Promise<void> => {
    const { config, stream } = await connectWt();
    // The bug: a >64KB gameState line silently disconnected. Now: guard is
    // 4MB AND the overflow declares dead so the tier reprobes.
    stream.ctrl.enqueue(new TextEncoder().encode('x'.repeat(70 * 1024)));
    await flush();
    expect(config.onDisconnect).not.toHaveBeenCalled(); // 70K is fine now
    stream.ctrl.enqueue(new TextEncoder().encode('x'.repeat(5 * 1024 * 1024)));
    await flush();
    expect(config.onDisconnect).toHaveBeenCalledWith(1006, 'wt line overflow');
  });

  it('reliable stream reset declares dead', async (): Promise<void> => {
    const { config, stream } = await connectWt();
    stream.ctrl.error(new Error('boom'));
    await flush();
    expect(config.onDisconnect).toHaveBeenCalledWith(1006, 'wt reliable stream reset: Error boom');
  });

  it('wt.closed resolving declares dead', async (): Promise<void> => {
    const { config, closeResolve } = await connectWt();
    closeResolve();
    await flush();
    expect(config.onDisconnect).toHaveBeenCalledWith(1006, 'webtransport closed');
  });

  it('wt.closed REJECTING declares dead (abnormal close)', async (): Promise<void> => {
    const { config, closeReject } = await connectWt();
    closeReject(new Error('quic reset'));
    await flush();
    expect(config.onDisconnect).toHaveBeenCalledWith(1006, 'webtransport closed: Error quic reset');
  });

  it('datagram lane ending degrades to reliable-only - the session lives', async (): Promise<void> => {
    const { config, t, dgrams } = await connectWt();
    dgrams.ctrl.close();
    await flush();
    expect(config.onDisconnect).not.toHaveBeenCalled();
    // Sends still succeed: binary now rides the enveloped reliable stream.
    expect(t.send(new Uint8Array([1, 2, 3]))).toBe(true);
  });

  it('multiple detectors firing still yields ONE onDisconnect', async (): Promise<void> => {
    const { config, stream, dgrams } = await connectWt();
    stream.ctrl.close();
    dgrams.ctrl.close();
    await flush();
    expect(config.onDisconnect).toHaveBeenCalledTimes(1);
  });

  it('deliberate disconnect() stays silent - teardown must not impersonate a drop', async (): Promise<void> => {
    const { t, config } = await connectWt();
    t.disconnect();
    await flush();
    expect(config.onDisconnect).not.toHaveBeenCalled();
    expect(t.connected()).toBe(false);
  });

  it('a hung post-ready stream setup declares dead (the join-timeout loop)', async (): Promise<void> => {
    vi.useFakeTimers();
    try {
      const { wt, closeResolve: _cr, closeReject: _cj } = fakeWt();
      // Stream negotiation never resolves - the session sits open
      // server-side while the parked join never flushes. Previously the
      // lane waited out the server's 15s join timeout, and the tier was
      // never benched (connectedAt=0), looping forever at ~16s.
      wt.createBidirectionalStream = () => new Promise((): void => undefined);
      const config = makeConfig();
      const t = new WebTransportGameTransport(config, wt as unknown as WebTransport);
      t.connect();
      await vi.advanceTimersByTimeAsync(8100);
      expect(config.onDisconnect).toHaveBeenCalledWith(1006, 'wt setup stall');
      expect(wt.close).toHaveBeenCalled();
      expect(config.onConnect).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('a well-formed line still parses and dispatches (no regression)', async (): Promise<void> => {
    const { config, stream } = await connectWt();
    stream.ctrl.enqueue(new TextEncoder().encode('{"type":"matchNotice","text":"hi"}\n'));
    await flush();
    expect(config.onMessage).toHaveBeenCalledWith({ type: 'matchNotice', text: 'hi' });
    expect(config.onDisconnect).not.toHaveBeenCalled();
  });

  it('a big legit frame (>64KB, under 4MB) is delivered, not killed', async (): Promise<void> => {
    const { config, stream } = await connectWt();
    const big = JSON.stringify({ type: 'serverWarn', text: 'x'.repeat(100 * 1024) });
    stream.ctrl.enqueue(new TextEncoder().encode(`${big  }\n`));
    await flush();
    expect(config.onMessage).toHaveBeenCalled();
    expect(config.onDisconnect).not.toHaveBeenCalled();
  });

  it('stamps reliable and datagram binary delivery lanes for losssim fidelity', async (): Promise<void> => {
    const { config, stream, dgrams } = await connectWt();
    const frame = new Uint8Array([MAGIC, 27, 0]);
    dgrams.ctrl.enqueue(frame);
    await flush();
    expect(config.onBinaryMessage).toHaveBeenCalledWith(frame, undefined, 'dg');
    const b64 = btoa(String.fromCharCode(...frame));
    stream.ctrl.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: 'bin', d: b64 })}\n`));
    await flush();
    expect(config.onBinaryMessage).toHaveBeenCalledWith(expect.any(Uint8Array), undefined, 'rel');
  });

});

describe('WebTransport binary routing', (): void => {
  it('shot claims stay reliable while volatile movement prefers datagrams', async (): Promise<void> => {
    const { wt } = fakeWt();
    const t = new WebTransportGameTransport(makeConfig(), wt);
    const reliable: string[] = [];
    const bin: Uint8Array[] = [];
    const datagrams: Uint8Array[] = [];
    const priv = t as unknown as {
      open: boolean;
      writer: { write(chunk: Uint8Array): Promise<void> } | null;
      binWriter: { write(chunk: Uint8Array): Promise<void> } | null;
      dgWriter: { write(chunk: Uint8Array): Promise<void> } | null;
    };
    priv.open = true;
    priv.writer = { write: async (chunk): Promise<void> => { reliable.push(new TextDecoder().decode(chunk)); } };
    priv.binWriter = { write: async (chunk): Promise<void> => { bin.push(chunk); } };
    priv.dgWriter = { write: async (chunk): Promise<void> => { datagrams.push(chunk); } };
    expect(t.send(new Uint8Array([MAGIC, WIRE_SHOT, 1]))).toBe(true);
    await flush();
    expect(bin.length).toBe(1);
    expect(datagrams.length).toBe(1);
    expect(reliable.length).toBe(0);
    expect(t.send(new Uint8Array([MAGIC, WIRE_POSITION, 1]))).toBe(true);
    await flush();
    expect(bin.length).toBe(1);
    expect(datagrams.length).toBe(2);
    for (let i = 0; i < 4; i += 1) {expect(t.send(new Uint8Array([MAGIC, WIRE_POSITION, 1]))).toBe(true);}
    await flush();
    expect(bin.length).toBe(2);
    expect(datagrams.length).toBe(5);
  });

  it('serializes reliable binary uplink writes instead of pipelining torn frames', async (): Promise<void> => {
    const { wt } = fakeWt();
    const t = new WebTransportGameTransport(makeConfig(), wt);
    const order: number[] = [];
    let releaseFirst: () => void = (): void => undefined;
    const firstWrite = new Promise<void>((resolve): void => { releaseFirst = resolve; });
    let writes = 0;
    const priv = t as unknown as {
      open: boolean;
      binWriter: { write(chunk: Uint8Array): Promise<void> } | null;
      dgWriter: { write(chunk: Uint8Array): Promise<void> } | null;
    };
    priv.open = true;
    priv.binWriter = { write: async (chunk): Promise<void> => {
      writes += 1;
      if (writes === 1) {await firstWrite;}
      order.push(chunk[4]!);
    } };
    priv.dgWriter = { write: async (): Promise<void> => undefined };
    expect(t.send(new Uint8Array([MAGIC, WIRE_SHOT, 1]))).toBe(true);
    expect(t.send(new Uint8Array([MAGIC, WIRE_SHOT, 2]))).toBe(true);
    await flush();
    expect(order).toEqual([]);
    releaseFirst();
    await flush();
    expect(order).toEqual([1, 2]);
  });
});
