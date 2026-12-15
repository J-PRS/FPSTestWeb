import { describe, it, expect } from 'bun:test';
import { WtSocketAdapter } from '../../src/WtServer.ts';

// Locally-initiated close() can't assume the session re-enters through
// session.closed - without die() in close(), kicks and idle reaps never
// reach onClose and the player stays registered as a zombie forever.
describe('scenario: WT socket teardown', () => {
  function mockSession() {
    let closeCalls = 0;
    const session = {
      ready: new Promise<void>(() => {}),
      closed: new Promise<{ closeCode?: number }>(() => {}),
      close() { closeCalls += 1; },
      async sendDatagram() {},
      incomingDatagrams() {
        return (async function* () { await new Promise(() => {}); yield new Uint8Array(); })() as AsyncIterable<Uint8Array>;
      },
      incomingBidirectionalStreams: new ReadableStream({ start() {} }),
      async createBidirectionalStream() { throw new Error('unimplemented'); },
    };
    return { session, closeCalls: () => closeCalls };
  }

  it('close() dies locally and reaches onClose', async () => {
    const { session, closeCalls } = mockSession();
    let closed = 0;
    const game = { onClose: () => { closed += 1; }, onMessage: () => {} };
    const adapter = new WtSocketAdapter(session as never, game as never);
    adapter.close(1000, 'kick');
    expect(closeCalls()).toBe(1);
    expect(closed).toBe(1);
    expect(adapter.readyState).toBe(3);
    adapter.close(); // idempotent - die() guards on open
    expect(closed).toBe(1);
  });

  it('serializes pipelined stream-2 writes before they reach the native writer', async () => {
    const { session } = mockSession();
    const game = { onClose: () => {}, onMessage: () => {} };
    const adapter = new WtSocketAdapter(session as never, game as never);
    const gates: (() => void)[] = [];
    let activeWrites = 0;
    let maxActiveWrites = 0;
    (adapter as unknown as { binWriter: unknown }).binWriter = {
      desiredSize: 0,
      async write() {
        activeWrites += 1;
        maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
        await new Promise<void>((resolve): void => { gates.push(resolve); });
        activeWrites -= 1;
      },
    };
    const tick = new Uint8Array([0x54, 0x1B, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    adapter.send(tick);
    adapter.send(tick);
    await new Promise((resolve): void => { setTimeout(resolve, 0); });
    expect(gates.length).toBe(1);
    gates.shift()?.();
    await new Promise((resolve): void => { setTimeout(resolve, 0); });
    expect(gates.length).toBe(1);
    gates.shift()?.();
    await new Promise((resolve): void => { setTimeout(resolve, 0); });
    expect(maxActiveWrites).toBe(1);
  });
});
