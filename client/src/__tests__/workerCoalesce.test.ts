import { describe, it, expect } from 'vitest';
import { coalesceTickFrames } from '../networking/WorkerTransport.js';
import { WIRE_TICK_V4, WIRE_TICK_V5, WIRE_BALLSEG } from '../../../shared/wire.js';

const MAGIC = 0x54;

function tickFrame(seq: number): Uint8Array {
  const u8 = new Uint8Array(32);
  u8[0] = MAGIC;
  u8[1] = WIRE_TICK_V4;
  new DataView(u8.buffer).setUint32(6, seq, true);
  return u8;
}

function segFrame(): Uint8Array {
  const u8 = new Uint8Array(48);
  u8[0] = MAGIC;
  u8[1] = WIRE_BALLSEG;
  return u8;
}

const j = (type: string): { kind: "ev"; j: never; at: number; } => ({ kind: 'ev' as const, j: { type } as never, at: 0 });
const b = (u8: Uint8Array): { kind: "ev"; b: Uint8Array<ArrayBufferLike>; at: number; } => ({ kind: 'ev' as const, b: u8, at: 0 });

describe('coalesceTickFrames', (): void => {
  it('keeps only the newest tick frame in a backlog', (): void => {
    const evs = [b(tickFrame(10)), j('playerHit'), b(tickFrame(12)), b(tickFrame(11)), b(tickFrame(13)), j('chat')];
    const out = coalesceTickFrames(evs, true);
    // shed marker first (seqs of the dropped frames), then the survivors
    expect(out).toHaveLength(4);
    expect(out[0]).toEqual({ kind: 'shed', seqs: [10, 12, 11] });
    expect(out[1]).toEqual(j('playerHit'));
    expect(new DataView((out[2] as { b: Uint8Array }).b.buffer).getUint32(6, true)).toBe(13);
    expect(out[3]).toEqual(j('chat'));
  });

  it('keeps cumulative quiet proof on the surviving v5 frame instead of copying it into shed markers', (): void => {
    const quietHeartbeat = tickFrame(12);
    quietHeartbeat[1] = WIRE_TICK_V5;
    quietHeartbeat[15] = 4;
    const newest = tickFrame(14);
    newest[1] = WIRE_TICK_V5;
    newest[15] = 8;
    const evs = [b(tickFrame(10)), b(quietHeartbeat), b(tickFrame(13)), b(newest)];
    const out = coalesceTickFrames(evs, true);
    expect(out[0]).toEqual({ kind: 'shed', seqs: [10, 12, 13] });
    expect((out[1] as { b: Uint8Array }).b[15]).toBe(8);
  });

  it('passes through non-tick frames and order', (): void => {
    const evs = [b(segFrame()), b(segFrame()), j('gameState')];
    expect(coalesceTickFrames(evs, true)).toHaveLength(3);
  });

  it('single tick survives unchanged', (): void => {
    const evs = [b(tickFrame(7))];
    expect(coalesceTickFrames(evs, true)).toHaveLength(1);
  });

  it('keeps the last-positioned newest tick, not an earlier-seq one', (): void => {
    const evs = [b(tickFrame(20)), b(tickFrame(15)), b(tickFrame(18)), b(tickFrame(19))];
    const out = coalesceTickFrames(evs, true);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ kind: 'shed', seqs: [15, 18, 19] });
    expect(new DataView((out[1] as { b: Uint8Array }).b.buffer).getUint32(6, true)).toBe(20);
  });
});

describe('unstalled drain', (): void => {
  it('keeps every tick frame - only a real stall coalesces', (): void => {
    const evs = [b(tickFrame(10)), j('playerHit'), b(tickFrame(12)), b(tickFrame(11)), j('chat')];
    expect(coalesceTickFrames(evs, false)).toHaveLength(5);
  });
});
