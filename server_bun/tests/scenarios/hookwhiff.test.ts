import { describe, it, expect } from 'bun:test';
import { mkRoom, step, freeze, twoPlayers } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import type { ServerMessage } from '../../../shared/protocol.ts';

type ProjMap = { projs: Map<string, unknown> };
const shellAlive = (room: unknown, id: string): boolean =>
  (room as unknown as { projectiles: ProjMap }).projectiles.projs.has(id);

describe('scenario: rope dart whiff', () => {
  // A dart thrown into open air must snap, not reel: no contact, no pull.
  // The fuse expires mid-flight (0.45s ttl, flat flight) - if ANY knockback
  // reaches the thrower, the expiry path is reeling off empty sky.
  it('a sky whiff never yanks the thrower', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [shooter] = twoPlayers(room);
    freeze(room, shooter.id, { x: 0, y: 31.5, z: 0 });

    const toShooter: ServerMessage[] = [];
    const origSend = room.connections.sendToPlayer.bind(room.connections);
    room.connections.sendToPlayer = (pid, m) => { if (pid === shooter.id) {toShooter.push(m); return 1;} return origSend(pid, m); };

    // Level-and-up into empty sky - no terrain, body, or creature contact
    // is geometrically possible on a flat field.
    const id = room.projectiles.spawn(shooter.id, WeaponType.Hook,
      { x: 0, y: 33.4, z: 0 }, { x: 0.5, y: 0.866, z: 0 }, { x: 0, y: 0, z: 0 });
    expect(id).toBeTruthy();
    const before = { ...room.moveSim.simPos(shooter.id)! };
    step(room, 30); // 1.5s - the 0.45s fuse is long dead
    const after = room.moveSim.simPos(shooter.id)!;

    const kbs = toShooter.filter((m) => m.type === 'knockback');
    expect(kbs.length).toBe(0);
    expect(Math.abs(after.x - before.x) + Math.abs(after.y - before.y) + Math.abs(after.z - before.z)).toBeLessThan(0.01);
  });

  // A ball lunging through the dart's path is a snapped line, not an
  // anchor - the critter is airborne half the time, so anchoring on it
  // reads as a mid-air yank off empty sky (the 'hook pulls on air' class).
  it('a creature connect never yanks the thrower', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [shooter] = twoPlayers(room);
    freeze(room, shooter.id, { x: 0, y: 31.5, z: 0 });
    const toShooter: ServerMessage[] = [];
    const origSend = room.connections.sendToPlayer.bind(room.connections);
    room.connections.sendToPlayer = (pid, m) => { if (pid === shooter.id) {toShooter.push(m); return 1;} return origSend(pid, m); };
    // Park a ball dead ahead at dart height, throw flat through it.
    (room.ballSim as unknown as { spawnBall(v: number, near?: unknown, pos?: unknown): void }).spawnBall(0, undefined, { x: 15, y: 32, z: 0 });
    const id = room.projectiles.spawn(shooter.id, WeaponType.Hook,
      { x: 0, y: 32.5, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    expect(id).toBeTruthy();
    // Death timing IS the contact proof: a connect kills the shell at
    // ~x15 (tick 2-3 at 110m/s), a whiff lives to the 0.45s fuse (tick 9).
    let diedAt = -1;
    for (let i = 0; i < 30; i += 1) {
      step(room, 1);
      if (diedAt < 0 && !shellAlive(room, id!)) {diedAt = i;}
    }
    expect(diedAt, 'shell never died').toBeGreaterThanOrEqual(0);
    expect(diedAt, 'shell outlived the contact point - the ball pass was a miss, test is vacuous').toBeLessThan(8);
    const after = room.moveSim.simPos(shooter.id)!;
    expect(toShooter.filter((m) => m.type === 'knockback').length).toBe(0);
    const before = { x: 0, y: 31.5, z: 0 };
    expect(Math.abs(after.x - before.x)).toBeLessThan(0.01);
  });
});
