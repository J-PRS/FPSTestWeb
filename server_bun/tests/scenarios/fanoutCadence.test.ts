import { wallMs } from '../../src/wallClock.ts';
import { describe, expect, it } from 'bun:test';
import { TickLoop } from '../../src/TickLoop.ts';
import { decodeTickFrame } from '../../../shared/wire.ts';
import { mkRoom, pin, seat } from './harness.ts';

// Quiet-room cadence: a record-empty tick must NOT ship every frame.
// The staggered heartbeat keeps ack/input pruning alive while the V5
// quiet count proves the missing seqs were intentional silence, not loss.
describe('fanout cadence', () => {
  it('record-empty ticks heartbeat instead of shipping every frame', () => {
    const room = mkRoom({ bots: 1 });
    const id = 'BOT-VEKTOR-01';
    seat(room, id);
    pin(room, id, { x: 0, y: 60, z: 0 });
    const frames: { seq: number; quiet: number }[] = [];
    room.connections.sendBinaryToPlayer = (_pid, data) => {
      const f = decodeTickFrame(data);
      if (f) {frames.push({ seq: f.tickSeq, quiet: f.quiet });}
      return 'sent' as const;
    };
    const loop = new TickLoop(new Map([['t', room]]), { tickLagMsMax: 0, tickLagMsSum: 0, tickLagSamples: 0, lastTickAt: 0 }, () => {});
    for (let i = 0; i < 10; i += 1) {loop.tickRoomNow(room, wallMs(Date.now() + i * 50));}
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames.length).toBeLessThanOrEqual(4);
    for (let i = 1; i < frames.length; i += 1) {
      const quietDelta = (frames[i]!.quiet - frames[i - 1]!.quiet + 256) % 256;
      expect(quietDelta).toBe(frames[i]!.seq - frames[i - 1]!.seq - 1);
    }
  });
});
