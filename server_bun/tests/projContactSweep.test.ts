import { describe, expect, it } from 'bun:test';
import { sweptBodyContactT, sweptCapsuleMinDist } from '../src/projContact.ts';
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

  it('detects a mid-step crossing that both endpoint capsules miss', (): void => {
    const cap = classCapsule('medium');
    const y = cap.centerOff;
    const from = { x: -5, y, z: 0 };
    const to = { x: 5, y, z: 0 };
    const c0 = { x: 0, y, z: -5 };
    const c1 = { x: 0, y, z: 5 };
    const min = sweptCapsuleMinDist(from, to, c0, c1, cap);
    expect(min.d).toBeCloseTo(0, 2);
    expect(min.t).toBeCloseTo(0.5, 2);
    const radius = cap.radius + 0.15;
    expect(sweptBodyContactT(from, to, c0, c1, cap, radius)).toBeCloseTo(0.5 - radius / (10 * Math.SQRT2), 2);
  });

  it('does not pay a growing hit envelope before that radius exists', (): void => {
    const cap = classCapsule('medium');
    const y = cap.centerOff;
    const c = { x: 0, y, z: 0 };
    const shell = { x: 1, y, z: 0 };
    const contact = sweptBodyContactT(shell, shell, c, c, cap, (t) => 1.1 * t);
    expect(contact).toBeCloseTo(1 / 1.1, 2);
    expect(contact).toBeGreaterThan(0.8);
  });

  it('treats non-finite swept geometry as a miss, never a hit', (): void => {
    const cap = classCapsule('medium');
    const y = cap.centerOff;
    const c = { x: 0, y, z: 0 };
    expect(sweptBodyContactT({ x: Number.NaN, y, z: 0 }, { x: 1, y, z: 0 }, c, c, cap, 99)).toBeUndefined();
  });

  it('refuses a victim endpoint the shell passed before the victim arrived', (): void => {
    const cap = classCapsule('medium');
    const y = cap.centerOff;
    const from = { x: -5, y, z: 0 };
    const to = { x: 5, y, z: 0 };
    const c0 = { x: 0, y, z: -5 };
    const c1 = { x: 0, y, z: 0 };
    const min = sweptCapsuleMinDist(from, to, c0, c1, cap);
    expect(min.d).toBeGreaterThan(2);
    expect(sweptBodyContactT(from, to, c0, c1, cap, cap.radius + 0.15)).toBeUndefined();
  });
});
