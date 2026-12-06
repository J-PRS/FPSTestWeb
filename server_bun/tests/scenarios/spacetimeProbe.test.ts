import { describe, it, expect } from 'bun:test';
import { mkRoom, step, pin } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import { spacetimeMin } from '../../src/projContact.ts';

// In-vitro validation of the spacetime probe: a shell fired dead-center
// at a stationary victim MUST show st near zero. If the probe can't
// reproduce that in controlled conditions, the prod distribution
// (uniformly 4-16m) is measurement artifact, not evidence.
describe('scenario: spacetime probe in-vitro', () => {
  it('true dead-center hit reads st near zero', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    room.players.addPlayer('vic');
    pin(room, 'sh', { x: -30, y: 31, z: 0 });
    pin(room, 'vic', { x: 0, y: 31, z: 0 });
    const vic = room.players.getPlayer('vic')!;
    // Victim history needs depth for the rewind scan - pin + step fills it.
    step(room, 40);
    const proj = room.projectiles.spawn('sh', WeaponType.BoltLauncher,
      { x: -30, y: 31.4, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })!;
    // Step a few ticks so the shell has an arc but has not yet hit.
    step(room, 3);
    const st = spacetimeMin(proj as never, vic as never, room.field ?? null);
    // Dead-center line at a stationary target: co-location is exact.
    expect(st).toBeLessThan(1.5);
  });
});
