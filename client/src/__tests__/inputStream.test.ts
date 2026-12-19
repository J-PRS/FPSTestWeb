import { describe, expect, it } from 'vitest';
import { InputStream } from '../networking/inputStream.js';

const MOVE = { forward: 1, right: 0, jump: 0, ski: 0 };
const ROT = { yaw: 0, pitch: 0 };

describe('InputStream.reset (reconnect epoch)', () => {
  it('clears the journal so wrong-room inputs cannot replay into corrections', () => {
    const s = new InputStream();
    s.sendMove(MOVE, ROT, () => {});
    s.sendMove({ ...MOVE, jump: 1 }, ROT, () => {});
    // New room echoes a small inputSeq - without reset(), every old-room
    // entry (all seq > it) would replay.
    s.reset();
    expect(s.inputsAfter(0)).toHaveLength(0);
  });

  it('clears change-only send state so the first post-reconnect move always emits', () => {
    const s = new InputStream();
    const sent: unknown[] = [];
    s.sendMove(MOVE, ROT, (m) => sent.push(m));
    s.reset();
    // Same held input as before the flap - must still emit: the server
    // never saw the release/edge that died on the dead lane.
    s.sendMove(MOVE, ROT, (m) => sent.push(m));
    expect(sent).toHaveLength(2);
  });

  it('keeps inputSeq monotonic across the reset', () => {
    const s = new InputStream();
    s.sendMove(MOVE, ROT, () => {});
    const {seq} = s;
    s.reset();
    expect(s.seq).toBe(seq);
    s.sendMove({ ...MOVE, forward: 0 }, ROT, (m) => expect((m as { seq: number }).seq).toBe(seq + 1));
  });

  it('held() reports nothing until the next real input edge', () => {
    const s = new InputStream();
    s.sendMove(MOVE, ROT, () => {});
    s.reset();
    expect(s.held()).toBeNull();
  });
});

describe('InputStream.resend watermark adoption', () => {
  it('adopts a server watermark ahead of the local seq so reclaimed-seat edges are not stale-dropped', () => {
    const s = new InputStream();
    const sent: { seq?: number }[] = [];
    s.sendMove(MOVE, ROT, () => {});
    // Fresh page rejoining inside the grace window: local seq is 1, the
    // surviving server shadow consumed hundreds before the flap.
    s.resend(400, (m) => sent.push(m as { seq?: number }), true);
    expect(sent).toHaveLength(1);
    expect(sent[0].seq).toBe(401);
    expect(s.seq).toBe(401);
  });

  it('never rewinds the local seq when the server watermark is behind (ordinary gap recovery)', () => {
    const s = new InputStream();
    const sent: { seq?: number }[] = [];
    s.sendMove(MOVE, ROT, () => {});
    s.sendMove({ ...MOVE, jump: 1 }, ROT, () => {});
    s.resend(1, (m) => sent.push(m as { seq?: number }), true);
    expect(sent[0].seq).toBe(3);
    expect(s.seq).toBe(3);
  });
});
