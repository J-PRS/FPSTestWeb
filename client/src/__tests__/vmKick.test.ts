import { describe, expect, it } from 'vitest';
import { stepKickSpring } from '../entities/vmKick.js';

describe('viewmodel recoil spring', (): void => {
  it('stays bounded through a 50ms frame with the fastest recoil tuning', (): void => {
    const kick = { kickVel: 22, kickDecay: 3.3 / 0.18 };
    const amount = stepKickSpring(0, kick, 0.05);
    expect(Number.isFinite(amount)).toBe(true);
    expect(Math.abs(amount)).toBeLessThanOrEqual(0.85);
    expect(amount).toBeGreaterThan(-0.3);
  });

  it('clamps both excursion directions and turns velocity back inward', (): void => {
    const pos = { kickVel: 1000, kickDecay: 20 };
    expect(stepKickSpring(0, pos, 0.05)).toBe(0.85);
    expect(pos.kickVel).toBeLessThanOrEqual(0);
    const neg = { kickVel: -1000, kickDecay: 20 };
    expect(stepKickSpring(0, neg, 0.05)).toBe(-0.85);
    expect(neg.kickVel).toBeGreaterThanOrEqual(0);
  });
});
