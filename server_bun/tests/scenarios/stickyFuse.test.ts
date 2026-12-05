import { describe, it, expect } from 'bun:test';
import { mkRoom, freeze, watch, twoPlayers, step } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';

interface LiveShell { p: { pos: { x: number; y: number; z: number } }; stuck?: { atAge?: number } }

// Sticky fuse clock: the design reads "a lobbed bomb midair is inert" -
// the 3s fuse starts at ATTACH, not birth (client replicas read the same
// contract). Measure stick-tick to pop-tick directly: 60 ticks (3s)
// either way of flying, where a birth-fuse pops early by the airtime.
describe('scenario: sticky fuse starts at attach', () => {
  it('the pop lands 3s after the stick, not 3s after birth', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const w = watch(room);
    const [a, b] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 60, z: 0 });
    freeze(room, b.id, { x: -60, y: 60, z: -60 }); // victim far off the lob line
    room.messages.handleMessage(a.id, {
      type: 'shotFired', dir: { x: 1, y: -1, z: 0 }, pos: { x: 0, y: 60, z: 0 }, // steep dive: sticks in ~12 ticks at any gravity - a lob's airtime scales with the knob
      weaponType: WeaponType.Sticky,
    } as never);
    const {projs} = (room.projectiles as unknown as { projs: Map<string, LiveShell> });
    let stickTick = -1;
    let destroyTick = -1;
    let lastPos = '';
    let frozen = 0;
    for (let i = 0; i < 160 && destroyTick < 0; i += 1) {
      step(room, 1);
      const shell = [...projs.values()][0];
      if (shell) {
        const key = `${shell.p.pos.x.toFixed(1)},${shell.p.pos.y.toFixed(1)},${shell.p.pos.z.toFixed(1)}`;
        if (key === lastPos) {
          frozen += 1;
          if (frozen >= 3 && stickTick < 0) {stickTick = i;}
        } else {
          frozen = 0;
          lastPos = key;
        }
      }
      if (w.count('projectileDestroyed') > 0) {destroyTick = i + 1;}
    }
    expect(stickTick).toBeGreaterThan(0);
    expect(destroyTick).toBeGreaterThan(0);
    // 60 ticks = the 3s fuse, +/-3 for stick-detection lag and tick phase.
    // The birth-clock pops early by the whole airtime (visible here as a
    // stick-to-pop gap far under 57).
    expect(destroyTick - stickTick).toBeGreaterThanOrEqual(55);
    expect(destroyTick - stickTick).toBeLessThanOrEqual(70);
  });
});
