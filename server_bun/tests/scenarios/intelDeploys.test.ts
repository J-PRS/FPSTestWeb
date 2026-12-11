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
});
