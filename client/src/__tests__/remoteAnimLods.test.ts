import { describe, expect, it } from 'vitest';

import { pickAnimCadence, pickAirborneJet } from '../entities/remoteAnim.js';

// CADENCE - Infinity = offscreen freeze; 0 = full rate; everything in
// between is a burst interval. The tiers compose with the distal-bone
// freeze (>= 1/30) and geo LOD (>70m) gates in remoteAnim.
describe('pickAirborneJet', (): void => {
  it('trusts the exact wire jet bit over vertical velocity', (): void => {
    expect(pickAirborneJet(0, true)).toBe(true);
    expect(pickAirborneJet(8, false)).toBe(false);
  });

  it('keeps the velocity heuristic only when the wire bit is absent', (): void => {
    expect(pickAirborneJet(8, undefined)).toBe(true);
    expect(pickAirborneJet(0, undefined)).toBe(false);
  });
});

describe('pickAnimCadence', (): void => {
  it('offscreen freezes the mixer entirely', (): void => {
    expect(pickAnimCadence(false, 0, true)).toBe(Infinity);
    expect(pickAnimCadence(false, 200 * 200, false)).toBe(Infinity);
  });

  it('near bodies animate at full rate', (): void => {
    expect(pickAnimCadence(true, 59 * 59, false)).toBe(0);
    expect(pickAnimCadence(true, 59 * 59, true)).toBe(0);
  });

  it('far and moving keeps the distance tiers', (): void => {
    expect(pickAnimCadence(true, 61 * 61, true)).toBe(1 / 30);
    expect(pickAnimCadence(true, 121 * 121, true)).toBe(1 / 15);
  });

  it('idle keeps the distance tiers - sub-15Hz reads as steppy', (): void => {
    // The 5Hz idle tier was reverted: idle sway at 5Hz visibly stepped.
    expect(pickAnimCadence(true, 61 * 61, false)).toBe(1 / 30);
    expect(pickAnimCadence(true, 121 * 121, false)).toBe(1 / 15);
    expect(pickAnimCadence(true, 500 * 500, false)).toBe(1 / 15);
  });

  it('every decimated tier still qualifies for distal-bone freeze', (): void => {
    // stepMixer gates distal freezing on animDt >= 1/30 - no tier may
    // fall inside (0, 1/30) or the freeze table silently stops applying.
    const cs = [61, 100, 121, 400].map((d): number => pickAnimCadence(true, d * d, true));
    cs.filter((c): boolean => c > 0).forEach((c): void => { expect(c).toBeGreaterThanOrEqual(1 / 30); });
  });
});
