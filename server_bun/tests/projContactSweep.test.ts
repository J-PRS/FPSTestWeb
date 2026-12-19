import { describe, expect, it } from 'bun:test';
import { sweptBodyContactT } from '../src/projContact.ts';
import { classCapsule } from '../../shared/botClasses.ts';

describe('sweptBodyContactT', (): void => {
  it('recovers the first capsule-entry fraction rather than end-of-step', (): void => {
    const cap = classCapsule('medium');
    const radius = cap.radius + 0.15;
    const c = { x: 0, y: cap.centerOff, z: 0 };
    const t = sweptBodyContactT({ x: -5, y: cap.centerOff, z: 0 }, { x: 5, y: cap.centerOff, z: 0 }, c, c, cap, radius);
    expect(t).toBeCloseTo((5 - radius) / 10, 2);
  });

  it('returns undefined for a clean miss and zero when already inside', (): void => {
    const cap = classCapsule('medium');
    const c = { x: 0, y: cap.centerOff, z: 0 };
    expect(sweptBodyContactT({ x: -5, y: cap.centerOff, z: 8 }, { x: 5, y: cap.centerOff, z: 8 }, c, c, cap, cap.radius)).toBeUndefined();
    expect(sweptBodyContactT({ x: 0, y: cap.centerOff, z: 0 }, { x: 5, y: cap.centerOff, z: 0 }, c, c, cap, cap.radius)).toBe(0);
  });
});
