import { describe, expect, it } from 'vitest';
import { createProjectileRegistry, nextShotId } from '../game/projectileRegistry.js';

describe('projectile shot nonces', () => {
  it('stays inside the 10-byte position-report shot tail even late in a session', () => {
    const registry = createProjectileRegistry();
    registry.seq = 1_679_614; // base36 zzzz - the largest four-digit sequence
    const id = nextShotId(registry);
    expect(id.length).toBeLessThanOrEqual(10);
    expect(id.endsWith('zzzz')).toBe(true);
  });

  it('uses base36 so pull 1000 does not alias pull 100 in the wire tail', () => {
    const registry = createProjectileRegistry();
    registry.seq = 999;
    const id = nextShotId(registry);
    expect(id.endsWith('1000')).toBe(false);
    expect(id.length).toBeLessThanOrEqual(10);
  });
});
