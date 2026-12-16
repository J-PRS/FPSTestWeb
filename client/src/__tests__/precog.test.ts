import { describe, it, expect } from 'vitest';
import { computeFallPoint } from '../game/precog.js';

const flat = (h: number) => (): number => h;

describe('precog computeFallPoint', (): void => {
  it('straight down onto flat terrain lands directly below', (): void => {
    const hit = computeFallPoint({ x: 5, y: 52, z: -3 }, { x: 0, y: 0, z: 0 }, 2, flat(0))!;
    // feet start at 50, fall 50m at g20: t = sqrt(2*50/20) ~= 2.24s
    expect(hit.x).toBeCloseTo(5, 1);
    expect(hit.z).toBeCloseTo(-3, 1);
    expect(hit.y).toBe(0);
    expect(hit.t).toBeCloseTo(2.24, 1);
  });

  it('horizontal velocity carries the impact downrange', (): void => {
    const hit = computeFallPoint({ x: 0, y: 52, z: 0 }, { x: 20, y: 0, z: 0 }, 2, flat(0))!;
    // ~2.24s at 20 m/s ~ 45m downrange
    expect(hit.x).toBeGreaterThan(40);
    expect(hit.x).toBeLessThan(50);
  });

  it('rising arc delays the impact past the straight-drop time', (): void => {
    const drop = computeFallPoint({ x: 0, y: 52, z: 0 }, { x: 0, y: 0, z: 0 }, 2, flat(0))!;
    const lob = computeFallPoint({ x: 0, y: 52, z: 0 }, { x: 0, y: 15, z: 0 }, 2, flat(0))!;
    expect(lob.t).toBeGreaterThan(drop.t);
  });

  it('downhill terrain answers farther out than flat would', (): void => {
    // slope descending +x at 1:1 - the ballistic arc meets it late
    const slope = (x: number): number => -x;
    const hit = computeFallPoint({ x: 0, y: 12, z: 0 }, { x: 15, y: 0, z: 0 }, 2, slope)!;
    expect(hit).not.toBeNull();
    expect(hit.x).toBeGreaterThan(5);
    expect(hit.y).toBeCloseTo(-hit.x, 1);
  });

  it('terminal velocity clamps absurd fall speed', (): void => {
    // -500 m/s is clamped to -100: 50m in well under the unclamped time
    const hit = computeFallPoint({ x: 0, y: 52, z: 0 }, { x: 0, y: -500, z: 0 }, 2, flat(0))!;
    expect(hit.t).toBeGreaterThan(0.4); // unclamped would be ~0.1s
  });

  it('returns null when terrain never answers inside the window', (): void => {
    const hit = computeFallPoint({ x: 0, y: 2, z: 0 }, { x: 0, y: 500, z: 0 }, 2, flat(-100_000));
    expect(hit).toBeNull();
  });
});
