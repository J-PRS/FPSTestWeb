import { describe, it, expect, vi } from 'vitest';
import type { ConnectionConfig } from '../networking/WebSocketConnection.js';
import { WebTransportGameTransport } from '../networking/tiersWebTransport.js';
import { MAGIC, WIRE_INPUTMOVE } from '../../../shared/wireCore.js';

// Input edges are change-only EVENTS, not superseding state: a lost edge
// leaves the server shadow free-running stale input until inputSync
// recovery (~200-300ms of wrong-input simulation = corrections). They are
// rare and tiny, so they must dual-path like shot evidence: datagram for
// speed, reliable copy for the guarantee.

function makeStream(writes?: Uint8Array[]) {
  const box = { ctrl: undefined as unknown as ReadableStreamDefaultController<Uint8Array> };
  const readable = new ReadableStream<Uint8Array>({ start: (c): void => { box.ctrl = c; } });
  const writable = new WritableStream<Uint8Array>({ write: (chunk): Promise<void> => { writes?.push(new Uint8Array(chunk)); return Promise.resolve(); } });
  return { readable, writable, ctrl: box.ctrl };
}

function fakeWt(dgWrites: Uint8Array[], relWrites: Uint8Array[]) {
  const gate = { res: undefined as unknown as () => void, rej: undefined as unknown as (e: unknown) => void };
  const closed = new Promise<void>((res, rej): void => { gate.res = res; gate.rej = rej; });
  const stream = makeStream(relWrites);
  const dgrams = makeStream();
  const wt = {
    ready: Promise.resolve(),
    closed,
    createBidirectionalStream: async () => ({ writable: stream.writable, readable: stream.readable }),
    datagrams: {
      readable: dgrams.readable,
      writable: new WritableStream<Uint8Array>({ write: (chunk): Promise<void> => { dgWrites.push(new Uint8Array(chunk)); return Promise.resolve(); } }),
    },
    close: vi.fn((): void => { gate.res(); }),
  };
  return { wt: wt as unknown as WebTransport, stream, dgrams };
}

function inputEdge(): Uint8Array {
  const u8 = new Uint8Array(11);
  u8[0] = MAGIC; u8[1] = WIRE_INPUTMOVE;
  return u8;
}

async function connectWt(dgWrites: Uint8Array[], relWrites: Uint8Array[]) {
  const { wt } = fakeWt(dgWrites, relWrites);
  const config: ConnectionConfig = {
    url: 'ws://x/ws', onConnect: vi.fn(), onDisconnect: vi.fn(), onMessage: vi.fn(), onBinaryMessage: vi.fn(), onError: vi.fn(),
  };
  const t = new WebTransportGameTransport(config, wt);
  t.connect();
  await vi.waitFor((): void => expect(config.onConnect).toHaveBeenCalled());
  return { t, config };
}

const flush = async (): Promise<void> => { await new Promise<void>((r): NodeJS.Timeout => setTimeout(r, 10)); };

describe('inputMove uplink lane', (): void => {
  it('dual-paths every input edge: volatile datagram plus a reliable copy', async (): Promise<void> => {
    const dg: Uint8Array[] = [];
    const rel: Uint8Array[] = [];
    const { t } = await connectWt(dg, rel);
    const edge = inputEdge();
    t.send(edge);
    await flush();
    const dgHit = dg.some((f): boolean => f.length === edge.length && f[1] === WIRE_INPUTMOVE);
    expect(dgHit).toBe(true);
    // Reliable copy: raw binary stream frame, or the base64 envelope on the
    // JSON reliable lane - either way the bytes must survive datagram loss.
    const relHit = rel.some((f): boolean => {
      if (f.length >= 2 + edge.length && f[2] === MAGIC && f[3] === WIRE_INPUTMOVE) {return true;}
      const text = new TextDecoder().decode(f);
      return text.includes('"type":"bin"');
    });
    expect(relHit).toBe(true);
  });
});
