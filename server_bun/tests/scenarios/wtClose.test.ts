import { describe, it, expect } from 'bun:test';
import { WtSocketAdapter } from '../../src/WtServer.ts';
import { WIRE_TICK_V5 } from '../../../shared/wire.ts';
import { setWallNow } from '../../src/wallClock.ts';

// Locally-initiated close() can't assume the session re-enters through
// session.closed - without die() in close(), kicks and idle reaps never
// reach onClose and the player stays registered as a zombie forever.
describe('scenario: WT socket teardown', () => {
  function mockSession() {
    let closeCalls = 0;
    const sent: Uint8Array[] = [];
    const stats = { packetsSent: 100, packetsLost: 0, rttMs: 40 };
    const session = {
      ready: new Promise<void>(() => {}),
      closed: new Promise<{ closeCode?: number }>(() => {}),
      close() { closeCalls += 1; },
      async sendDatagram(data: Uint8Array) { sent.push(data); },
      incomingDatagrams() {
        return (async function* () { await new Promise(() => {}); yield new Uint8Array(); })() as AsyncIterable<Uint8Array>;
      },
      incomingBidirectionalStreams: new ReadableStream({ start() {} }),
      async createBidirectionalStream() { throw new Error('unimplemented'); },
      _connectionStats() { return stats; },
    };
    return { session, closeCalls: () => closeCalls, sent, stats };
  }

  it('duplicates superseding ticks only after an interval QUIC loss burst', async () => {
    const { session, sent, stats } = mockSession();
    const game = { onClose: () => {}, onMessage: () => {} };
    const adapter = new WtSocketAdapter(session as never, game as never);
    let now = 1000;
    setWallNow(() => now);
    try {
      const tick = new Uint8Array([0x54, WIRE_TICK_V5, 1, 2, 3]);
      adapter.send(tick);
      expect(sent.length).toBe(1); // baseline sample only - no bandwidth tax yet
      now += 1001;
      stats.packetsSent = 200;
      stats.packetsLost = 4;
      adapter.send(tick);
      expect(sent.length).toBe(2);
      await new Promise((resolve): void => { setTimeout(resolve, 35); });
      expect(sent.length).toBe(3);
      expect(sent[2]).not.toBe(tick);
      expect([...sent[2]!]).toEqual([...tick]);
      expect(adapter.liveQuicStats()?.tickDups).toBe(1);
    } finally {
      setWallNow();
      adapter.close(1000, 'test done');
    }
  });

  it('tickNack arms redundancy immediately and severe loss scales to two spares', async () => {
    const { session, sent, stats } = mockSession();
    const game = { onClose: () => {}, onMessage: () => {} };
    const adapter = new WtSocketAdapter(session as never, game as never);
    let now = 1000;
    setWallNow(() => now);
    try {
      const tick = new Uint8Array([0x54, WIRE_TICK_V5, 1, 2, 3]);
      adapter.send(tick);
      expect(sent.length).toBe(1);
      adapter.noteTickNack();
      adapter.send(tick);
      await new Promise((resolve): void => { setTimeout(resolve, 30); });
      expect(sent.length).toBe(3); // nack: original pair + one spare
      now += 1600;
      stats.packetsSent = 200;
      stats.packetsLost = 25; // 25% interval - severe, not single-digit noise
      adapter.send(tick);
      await new Promise((resolve): void => { setTimeout(resolve, 55); });
      expect(sent.length).toBe(6); // severe: original plus two spaced spares
    } finally {
      setWallNow();
      adapter.close(1000, 'test done');
    }
  });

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

});
