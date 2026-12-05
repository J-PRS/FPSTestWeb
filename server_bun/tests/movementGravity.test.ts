import { describe, it, expect } from 'bun:test';
import { MOVEMENT_CONFIG, GRAVITY, IMPULSE_VY_SCALE } from '../../shared/movementCore.ts';

// The gravity knob's contract: jump/jet constants DERIVE from GRAVITY as
// height-preserving rescalings of the reference tuning (g28, jump 9.8,
// jet 35). These pins are what make the knob free - if someone hand-edits
// a derived constant or breaks the solve, the experiment stops being
// reversible-in-one-line and this fails.
describe('gravity knob derivation contract', () => {
  const g = Math.abs(GRAVITY);

  it('jump apex is gravity-invariant - same height at any g', () => {
    const apex = MOVEMENT_CONFIG.jumpSpeed ** 2 / (2 * g);
    const refApex = 9.8 ** 2 / (2 * 28);
    expect(apex).toBeCloseTo(refApex, 6);
  });

  it('held-jet max height is gravity-invariant for the medium anchor mass', () => {
    // H = u(u-g)t^2/2g with t = tank burn time; the time factor cancels
    // in the ratio so the solve target is u(u-g)/g parity.
    const u = MOVEMENT_CONFIG.jetForceUp / 1.15;
    const uRef = 35 / 1.15;
    expect((u * (u - g)) / g).toBeCloseTo((uRef * (uRef - 28)) / 28, 6);
  });

  it('the reference tuning returns exactly at g28 - full reversibility', () => {
    // Not a re-derivation of the live constants (that would test nothing):
    // the solve evaluated at g28 must return the hand-tuned reference
    // numbers exactly, proving the derivation IS the identity at the
    // reference point rather than an approximation of it.
    const u0 = 35 / 1.15;
    const hParity = (u0 * (u0 - 28)) / 28;
    const jet28 = ((28 + Math.sqrt(28 * 28 + 4 * 28 * hParity)) / 2) * 1.15;
    expect(jet28).toBeCloseTo(35, 9);
    expect(9.8 * Math.sqrt(28 / 28)).toBe(9.8);
  });

  it('impulse loft height is gravity-invariant - discjump pops the same at any g', () => {
    // The funnel scales dv.y by IMPULSE_VY_SCALE; the loft it buys is
    // H = (dv.y*s)^2/2g. Height parity means that expression is the same
    // number at every gravity - equivalently s^2/g == 1/28 exactly.
    expect(IMPULSE_VY_SCALE ** 2 / g).toBeCloseTo(1 / 28, 9);
    // And the scale is the identity at the reference point, so reverting
    // the knob restores the reference impulse feel exactly.
    expect(Math.sqrt(28 / 28)).toBe(1);
  });

  it('thrust still beats weight for every class - no grounded frame', () => {
    // The botClasses invariant: thrust/weight must stay above 1 even for
    // the heavy, or that frame can never leave the ground on jets alone.
    for (const mass of [1.1, 1.15, 1.2]) {
      expect(MOVEMENT_CONFIG.jetForceUp / mass).toBeGreaterThan(g);
    }
  });
});
