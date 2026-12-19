import { describe, it, expect } from 'bun:test';
import { encodePosition, decodePosition } from '../../shared/wire.ts';
import { expandPaintStamp } from '../src/paintStamp.ts';

// The drawn-ghost paint stamp rides the position tail as u32 low bits of
// the epoch-ms paint moment (20B aim shape). Epoch ms needs more than 32
// bits, so the stamp truncates - safe because consumers only diff it
// against wallNow inside a 2s window, where modular arithmetic is exact.
// These round-trips lock the tail sizing: the 20B shape must never
// collide with the legacy 14/15B parse in either direction.

const POS = { x: 1, y: 2, z: 3 };
const ROT = { yaw: 0.5, pitch: 0.1 };
const VEL = { x: 0, y: 0, z: 0 };
const EPOCH = 1_765_000_000_000; // realistic Date.now() domain

describe('position aim tail: paint stamp', () => {
  it('round-trips pt truncated to u32 low bits, re-expanding exactly', () => {
    const pt = EPOCH - 350;
    const f = encodePosition(POS, ROT, VEL, 7, 40, {
      inputSeq: 99, input: { forward: 1, right: 0, jump: 0, ski: 1, jet: 0 },
      aim: { wid: 5, x: 10, y: 20, z: 30, d: 1, pt },
    });
    const d = decodePosition(f);
    expect(d?.aim?.pt).toBe(Math.round(pt) >>> 0);
    expect(d?.aim?.d).toBe(1);
    expect(d?.inputSeq).toBe(99);
    // noteGhost's re-expansion: modular delta against the receive epoch.
    expect(expandPaintStamp(d!.aim!.pt!, EPOCH)).toBe(pt);
  });

  it('keeps a slightly future paint stamp future instead of wrapping it 49 days into the past', () => {
    // Residual clock error can make an honest paint stamp land a few
    // hundred ms ahead of the server's receive epoch. The u32 expansion
    // must choose the nearest epoch, not the always-past one.
    const pt = EPOCH + 220;
    const f = encodePosition(POS, ROT, VEL, 7, 40, {
      aim: { wid: 5, x: 10, y: 20, z: 30, d: 1, pt },
    });
    const d = decodePosition(f);
    expect(expandPaintStamp(d!.aim!.pt!, EPOCH)).toBe(pt);
  });

  it('carries pt without the direct byte', () => {
    const pt = EPOCH - 100;
    const f = encodePosition(POS, ROT, VEL, 7, 40, { aim: { wid: 5, x: 10, y: 20, z: 30, pt } });
    const d = decodePosition(f);
    expect(d?.aim?.pt).toBe(Math.round(pt) >>> 0);
    expect(d?.aim?.d).toBeUndefined();
  });

  it('carries exact shot attribution plus quantized victim render lag in the 30B tail', () => {
    const pt = EPOCH - 100;
    const f = encodePosition(POS, ROT, VEL, 7, 40, {
      aim: { wid: 5, x: 10, y: 20, z: 30, d: 1, pt, shot: 'sabczz', viewLagMs: 132 },
    });
    const d = decodePosition(f);
    expect(d?.aim?.shot).toBe('sabczz');
    expect(d?.aim?.viewLagMs).toBe(132);
    expect(d?.aim?.d).toBe(1);
  });

  it('preserves the exact splash verdict byte through paint and bootstrap tails', () => {
    const painted = encodePosition(POS, ROT, VEL, 8, 40, {
      aim: { wid: 5, x: 10, y: 20, z: 30, d: 2, pt: 1234, shot: 'splash42' },
    });
    const pd = decodePosition(painted);
    expect(pd?.aim?.d).toBe(2);
    expect(pd?.aim?.shot).toBe('splash42');
    const boot = encodePosition(POS, ROT, VEL, 8, 40, {
      aim: { wid: 5, x: 10, y: 20, z: 30, d: 2, shot: 'splash42' },
    });
    const bd = decodePosition(boot);
    expect(bd?.aim?.d).toBe(2);
    expect(bd?.aim?.shot).toBe('splash42');
  });

  it('carries exact shot attribution before clock sync through the 25B tail', () => {
    const f = encodePosition(POS, ROT, VEL, 7, 40, {
      inputSeq: 99, input: { forward: 1, right: 0, jump: 0, ski: 1, jet: 0 },
      aim: { wid: 5, x: 10, y: 20, z: 30, d: 1, shot: 'sabczz' },
    });
    const d = decodePosition(f);
    expect(d?.aim?.shot).toBe('sabczz');
    expect(d?.aim?.pt).toBeUndefined();
    expect(d?.aim?.d).toBe(1);
    expect(d?.inputSeq).toBe(99);
  });

  it('legacy 14/15B shapes still decode with no pt', () => {
    const legacy = encodePosition(POS, ROT, VEL, 7, 40, {
      inputSeq: 99, input: { forward: 1, right: 0, jump: 0, ski: 1, jet: 0 },
      aim: { wid: 5, x: 10, y: 20, z: 30, d: 1 },
    });
    const d = decodePosition(legacy);
    expect(d?.aim?.d).toBe(1);
    expect(d?.aim?.pt).toBeUndefined();
    expect(d?.inputSeq).toBe(99);
    const bare = encodePosition(POS, ROT, VEL, 7, 40, { aim: { wid: 5, x: 10, y: 20, z: 30 } });
    expect(decodePosition(bare)?.aim?.wid).toBe(5);
  });
});
