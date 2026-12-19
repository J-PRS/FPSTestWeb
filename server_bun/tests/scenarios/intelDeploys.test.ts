import { describe, expect, it } from 'bun:test';
import { mkRoom, pin, step } from './harness.ts';

// Deployable intel stamping: the LOS sweep keys enemy plants `deploy:<id>`
// into the per-player contact feed - the client marker gate reads exactly
// this namespace. (Born as the zz probe hunting missing IFF dots.)

describe('scenario: deploy intel stamping', () => {
  it('enemy turret in the open stamps deploy:<id> for observers', () => {
    const room = mkRoom({}, 'tdm');
    room.players.addPlayer('me', 'alpha', 'none', 'medium');
    room.players.addPlayer('foe', 'bravo', 'none', 'medium');
    pin(room, 'me', { x: 0, y: 30, z: 0 });
    pin(room, 'foe', { x: 0, y: 30, z: 40 });
    room.deployables.handleDeploy('foe', 'turret', { x: 2, y: 31, z: 38 });
    step(room, 30); // past the first 1s sweep
    const contacts = room.intel.contactsFor('me');
    expect(contacts.some((c) => c.id.startsWith('deploy:'))).toBe(true);
  });

  it('same probe in FFA (no teams)', () => {
    const room = mkRoom({}, 'headhunt');
    room.players.addPlayer('me', 'alpha', 'none', 'medium');
    room.players.addPlayer('foe', 'bravo', 'none', 'medium');
    pin(room, 'me', { x: 0, y: 30, z: 0 });
    pin(room, 'foe', { x: 0, y: 30, z: 40 });
    room.deployables.handleDeploy('foe', 'turret', { x: 2, y: 31, z: 38 });
    step(room, 30);
    const contacts = room.intel.contactsFor('me');
    expect(contacts.some((c) => c.id.startsWith('deploy:'))).toBe(true);
  });

  // Mobile-vs-static memory: the 60s static linger is justified by "the
  // target cannot walk out of its last-known" - a mover inverts that into
  // a live tracker. Drones must fade at the player-grade ~4s base linger
  // once LOS breaks; turrets keep the long static memory.
  it('drone contact fades near base linger after LOS breaks', () => {
    const room = mkRoom({}, 'tdm');
    room.players.addPlayer('me', 'alpha', 'none', 'medium');
    room.players.addPlayer('foe', 'bravo', 'none', 'medium');
    pin(room, 'me', { x: 0, y: 30, z: 0 });
    pin(room, 'foe', { x: 0, y: 30, z: 40 });
    room.deployables.handleDeploy('foe', 'drone', { x: 2, y: 31, z: 38 });
    step(room, 30); // stamp the contact
    const key = () => room.intel.contactsFor('me').find((c) => c.id.startsWith('deploy:'));
    expect(key()).toBeDefined();
    pin(room, 'me', { x: 500, y: 30, z: 500 }); // LOS + range broken
    step(room, 20 * 6); // ~6s - past BASE_LINGER (4s), far under 60s
    expect(key()).toBeUndefined();
  });

  it('turret contact survives the same window (static memory)', () => {
    const room = mkRoom({}, 'tdm');
    room.players.addPlayer('me', 'alpha', 'none', 'medium');
    room.players.addPlayer('foe', 'bravo', 'none', 'medium');
    pin(room, 'me', { x: 0, y: 30, z: 0 });
    pin(room, 'foe', { x: 0, y: 30, z: 40 });
    room.deployables.handleDeploy('foe', 'turret', { x: 2, y: 31, z: 38 });
    step(room, 30);
    const key = () => room.intel.contactsFor('me').find((c) => c.id.startsWith('deploy:'));
    expect(key()).toBeDefined();
    pin(room, 'me', { x: 500, y: 30, z: 500 });
    step(room, 20 * 6);
    expect(key()).toBeDefined();
    expect(key()!.fresh).toBe(false); // memory-grade, not live
  });
});
