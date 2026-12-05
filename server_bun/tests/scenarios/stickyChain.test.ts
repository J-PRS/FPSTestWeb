import { describe, it, expect } from 'bun:test';
import { mkRoom, freeze, watch, twoPlayers, step } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';

// Sticky chain: a detonation cooks every sibling in its blast radius -
// the cascade is the weapon's identity. Throws spaced 1s apart must pop
// within a few ticks of each other, not 1s apart: the first pop cooks
// the second. Guards the attach-relative fuse epoch (the cook aged
// siblings to a birth-clock ttl - a stuck shell never expired).
describe('scenario: sticky chain cook-off', () => {
  it('the first pop cooks the sibling - destroys land within ticks, not the throw spacing', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const w = watch(room);
    const [a, b] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 60, z: 0 });
    freeze(room, b.id, { x: -60, y: 60, z: -60 });
    const toss = (): void => {
      room.messages.handleMessage(a.id, {
        type: 'shotFired', dir: { x: 1, y: -1, z: 0 }, pos: { x: 0, y: 60, z: 0 }, // steep dive: sticks in ~12 ticks at any gravity - a lob's airtime scales with the knob
        weaponType: WeaponType.Sticky,
      } as never);
    };
    toss();
    step(room, 20); // 1s spacing - both stick near the same arc landing
    toss();
    const destroyTicks: number[] = [];
    for (let i = 0; i < 160 && destroyTicks.length < 2; i += 1) {
      step(room, 1);
      const n = w.count('projectileDestroyed');
      while (destroyTicks.length < n) {destroyTicks.push(i + 1);}
    }
    expect(destroyTicks.length).toBe(2);
    // Uncooked, the second pop trails the first by the 20-tick throw
    // spacing. Cooked, it follows within a few ticks of the blast.
    expect(destroyTicks[1]! - destroyTicks[0]!).toBeLessThan(10);
  });
});
