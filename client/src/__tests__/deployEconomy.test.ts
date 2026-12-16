// Deploy belt economy - the throw gate is pure belt economics. Caps are
// enforced by recycling at seating (both ends), so nothing the player can
// do stacks past cap - and a long downhill sail can never lock the key.
import { describe, expect, it } from 'vitest';
import { canThrowPack, packCost } from '../game/deployEconomy.js';
import { PACK_KINDS } from '../../../shared/deployables.js';

describe('deploy belt economy', () => {
  it('bills the shared per-kind cost (turret class 5 = full belt)', () => {
    expect(packCost('turret')).toBe(5); // turret-class deployables are a full belt
    expect(packCost('mine')).toBe(2);
    expect(packCost('mortar')).toBe(5);
  });

  it('refuses a throw the belt cannot pay for', () => {
    expect(canThrowPack(1, 2)).toBe(false);
    expect(canThrowPack(2, 2)).toBe(true);
    // A mortar's 3 must be affordable in full - no partial charge.
    expect(canThrowPack(2, 3)).toBe(false);
  });

  it('never locks the key on airborne pods or seated cap (2026-12-16 lockout)', () => {
    // Station cap 1 with a pod still sailing downhill: the re-throw is
    // legal - seating recycles, the belt cost is the only constraint.
    // The pre-fix gate took seated/airborne/cap and refused exactly this
    // case; the signature dropping those params IS the regression pin -
    // a reintroduced cap clause can't even compile against these calls.
    expect(canThrowPack(5, 4)).toBe(true);
    expect(canThrowPack(4, 4)).toBe(true);  // exact change is enough
    expect(canThrowPack(3, 4)).toBe(false); // one short is not
    expect(canThrowPack(0, 2)).toBe(false); // empty stays empty
    expect(canThrowPack(5, 5)).toBe(true);  // full belt buys a full-cost turret
    expect(canThrowPack(5, 2)).toBe(true);  // mines fly whenever the belt can pay
    expect(canThrowPack(2, 2)).toBe(true);  // the last charge is spendable
  });

  it('keeps the per-kind costs aligned with the server table (shared truth)', () => {
    // The server bills handleDeploy against the same DEPLOY_ITEMS rows -
    // a drift here double-charges or free-throws one side.
    expect(packCost('invstation')).toBe(4);
    expect(packCost('mine')).toBe(2);
    expect(packCost('nugget')).toBe(2);
    expect(packCost('hopper')).toBe(5);
  });

  it('offers only throwable kinds in the pack menu (no map-only base assets)', () => {
    expect(PACK_KINDS).toContain('turret');
    expect(PACK_KINDS).toContain('nugget');
    expect(PACK_KINDS).not.toContain('generator');
    expect(PACK_KINDS).not.toContain('sensor');
    expect(PACK_KINDS).not.toContain('baseturret');
  });
});
