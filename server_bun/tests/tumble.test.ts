import { describe, it, expect } from 'bun:test';
import { tumbleRun, type TumbleState } from '../../shared/tumble.ts';
import { NUG_TUMBLE } from '../../shared/pickups.ts';

/** shared/tumble.ts is the ONE pickup integrator - RoomPickups (server
 *  authority) and Nugget.serverTumble (client replica) both consume it.
 *  These tests pin the behaviors the mirror depends on; the hover-gem
 *  regression is the 2026-11-28 bug that had to be patched in both
 *  copies back when the loop was hand-mirrored. */

const flat = (h: number): (x: number, z: number) => number => (): number => h;

function mkState(pos: { x: number; y: number; z: number }, vel: { x: number; y: number; z: number }): TumbleState {
  return { pos: { ...pos }, vel: { ...vel }, tacc: 0 };
}

/** Run until settle or the step budget dies - returns the settle step count. */
function runToRest(s: TumbleState, groundAt: (x: number, z: number) => number, maxSteps = 400): { settled: boolean; steps: number } {
  for (let i = 0; i < maxSteps; i += 1) {
    if (tumbleRun(s, 0.05, groundAt)) {return { settled: true, steps: i + 1 };}
  }
  return { settled: false, steps: maxSteps };
}

describe('shared tumble sim', () => {
  it('a launched gem bounces then settles ON the ground, never mid-air', () => {
    const s = mkState({ x: 0, y: 10, z: 0 }, { x: 6, y: 2, z: 0 });
    const gy = 0 + NUG_TUMBLE.groundLift;
    const r = runToRest(s, flat(0));
    expect(r.settled).toBe(true);
    // Rest is exactly at ground+lift - the hover bug parked gems at a
    // bounce apex because settle had no contact gate.
    expect(s.pos.y).toBeCloseTo(gy, 6);
    expect(s.vel.x).toBe(0);
    expect(s.vel.y).toBe(0);
    expect(s.vel.z).toBe(0);
  });

  it('no settle at a slow bounce apex - the hover regression', () => {
    // Nearly flat toss: the apex vy crosses zero with tiny xz - the
    // all-axes-quiet reading the un-gated settle used to freeze on.
    const s = mkState({ x: 0, y: 1, z: 0 }, { x: 0.2, y: 1.5, z: 0.1 });
    let airbornMinY = Infinity;
    for (let i = 0; i < 200; i += 1) {
      const settled = tumbleRun(s, 0.05, flat(0));
      // Before the first ground contact the gem must never settle.
      if (s.pos.y > 0 + NUG_TUMBLE.groundLift + 0.01) {
        expect(settled).toBe(false);
      }
      airbornMinY = Math.min(airbornMinY, s.pos.y);
    }
    // Eventually it does settle (friction kills the skid) - at ground.
    expect(s.pos.y).toBeCloseTo(NUG_TUMBLE.groundLift, 6);
  });

  it('deterministic: identical inputs land identical rests', () => {
    const a = mkState({ x: 3, y: 8, z: -2 }, { x: 5, y: 3, z: -4 });
    const b = mkState({ x: 3, y: 8, z: -2 }, { x: 5, y: 3, z: -4 });
    const ground = (x: number, z: number): number => Math.sin(x * 0.1) * 2 + Math.cos(z * 0.07) * 1.5;
    runToRest(a, ground);
    runToRest(b, ground);
    expect(a.pos).toEqual(b.pos);
    expect(a.vel).toEqual(b.vel);
  });

  it('partition-insensitive: same total time in different dt chunks converges', () => {
    // The fixed 50ms cell grid exists so friction bleed composes
    // identically no matter how the input dt is partitioned (jitter).
    const a = mkState({ x: 0, y: 5, z: 0 }, { x: 4, y: 1, z: 2 });
    const b = mkState({ x: 0, y: 5, z: 0 }, { x: 4, y: 1, z: 2 });
    // a: uniform 50ms feeds. b: jittered feeds summing to the same time.
    for (let i = 0; i < 120; i += 1) {tumbleRun(a, 0.05, flat(0));}
    const feeds = [0.02, 0.08, 0.03, 0.07, 0.05];
    let fi = 0;
    let acc = 0;
    while (acc < 6) {
      const d = feeds[fi % feeds.length]!;
      fi += 1;
      acc += d;
      tumbleRun(b, d, flat(0));
    }
    // Both should settle within a cell of each other (accumulator phase
    // differs by construction; rest positions converge because friction
    // is cell-composed, not wall-composed).
    const d = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y, a.pos.z - b.pos.z);
    expect(d).toBeLessThan(0.5);
  });

  it('zero velocity never accumulates - no phantom gravity drop', () => {
    const s = mkState({ x: 0, y: 5, z: 0 }, { x: 0, y: 0, z: 0 });
    tumbleRun(s, 1, flat(0));
    expect(s.tacc).toBe(0);
    expect(s.pos.y).toBe(5); // server truth: only edges start tumbles
  });

  it('onSettle fires exactly once per tumble', () => {
    const s = mkState({ x: 0, y: 3, z: 0 }, { x: 2, y: 0, z: 0 });
    let once = 0;
    for (let i = 0; i < 200; i += 1) {tumbleRun(s, 0.05, flat(0), (): void => { once += 1; });}
    expect(once).toBe(1); // one tumble, one settle, one callback
  });

  it('onCell fires at each cell start - the client render-lerp anchor', () => {
    const s = mkState({ x: 0, y: 2, z: 0 }, { x: 3, y: 1, z: 0 });
    let cells = 0;
    tumbleRun(s, 0.2, flat(0), undefined, (): void => { cells += 1; });
    expect(cells).toBe(4); // 0.2s = four 50ms cells (no early settle in air)
  });
});
