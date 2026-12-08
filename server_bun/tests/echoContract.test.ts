/** The spawn echo contract the client arc replication relies on:
 *  the echoed (pos, vel, age) triple is the POST-fast-forward state,
 *  internally consistent - a receiver seeding from it and projecting
 *  ballistically flies the identical arc the server flies. Written
 *  against the along-track divergence class (stale-vy restarts). */
import { describe, it, expect } from 'bun:test';
import { simMs } from '../src/simClock.ts';
import { Room } from '../src/Room.ts';
import { resolveMapSpec } from '../../shared/mapSpec.ts';
import { WeaponType, getWeaponStats } from '../../shared/weapons.ts';
import { GRAVITY } from '../../shared/movement.ts';
import type { Heightfield } from '../../shared/heightfield.ts';

const flat: Heightfield = { size: 4, data: new Uint8Array(16).fill(60), stride: 1 };

interface ProjRec { p: { pos: { x: number; y: number; z: number }; vel: { x: number; y: number; z: number }; age: number }; birth: { v: [number, number, number] } }

function arena() {
  const room = new Room('t', flat, '', resolveMapSpec({ mode: 'dm' }));
  const shooter = room.players.addPlayer('BOT-VEKTOR-01');
  shooter.isBot = true;
  shooter.protectedUntil = simMs(0);
  return { room, shooter };
}

function recs(room: Room): Map<string, ProjRec> {
  return (room.projectiles as unknown as { projs: Map<string, ProjRec> }).projs;
}

describe('spawn echo contract', () => {
  it('fast-forwarded state ages velocity with gravity, not just position', () => {
    const { room, shooter } = arena();
    const lagS = 0.3;
    // Mortar: gravity shell, flat-ish launch with real vy.
    room.projectiles.spawn(shooter.id, WeaponType.Mortar,
      { x: 0, y: 200, z: 0 }, { x: 0.9, y: 0.43, z: 0 }, { x: 0, y: 0, z: 0 }, { lagS });
    const rec = [...recs(room).values()][0];
    expect(rec).toBeDefined();
    expect(rec!.p.age).toBeCloseTo(lagS, 5);
    // The regression pin: vy at the stamped age must be launch minus
    // gravity x age (within Euler-integration drift), never launch vy.
    const stats = getWeaponStats(WeaponType.Mortar)!;
    void stats;
    const g = GRAVITY;
    const vyLaunch = rec!.birth.v[1];
    const agedVy = vyLaunch + g * lagS;
    // semi-implicit Euler at 5ms substeps lands within 1% of analytic.
    expect(rec!.p.vel.y).toBeCloseTo(agedVy, 1);
    expect(Math.abs(rec!.p.vel.y - vyLaunch)).toBeGreaterThan(1); // actually aged
  });

  it('echo state is arc-consistent: projecting it forward matches the server tick arc', () => {
    const { room, shooter } = arena();
    const lagS = 0.25;
    room.projectiles.spawn(shooter.id, WeaponType.Mortar,
      { x: 0, y: 200, z: 0 }, { x: 0.9, y: 0.43, z: 0 }, { x: 0, y: 0, z: 0 }, { lagS });
    const rec = [...recs(room).values()][0]!;
    // Capture exactly what the echo carries: pos/vel/age at this instant.
    const ePos = { ...rec.p.pos };
    const eVel = { ...rec.p.vel };
    // Fly the server forward 0.4s of ticks.
    const T = 0.4;
    const STEPS = Math.round(T / 0.05); // integer-counted: 0.05 is binary-inexact, t-accumulated loops drift a step
    for (let i = 0; i < STEPS; i += 1) {room.projectiles.tick(0.05);}
    if (recs(room).size === 0) {return;} // died on terrain - not this scenario at y=200
    const srv = rec.p.pos;
    // The client replication: seed at echo state, integrate semi-implicit
    // on the same 50ms grid - must land within centimeters of the server.
    let cx = ePos.x, cy = ePos.y, cz = ePos.z;
    const cvx = eVel.x, cvz = eVel.z;
    let cvy = eVel.y;
    const dt = 0.05;
    for (let i = 0; i < STEPS; i += 1) {
      cvy += GRAVITY * dt; cx += cvx * dt; cy += cvy * dt; cz += cvz * dt;
    }
    const err = Math.hypot(cx - srv.x, cy - srv.y, cz - srv.z);
    expect(err).toBeLessThan(0.05);
  });

  it('zero-lag spawns echo birth state verbatim (age 0, launch vel)', () => {
    const { room, shooter } = arena();
    room.projectiles.spawn(shooter.id, WeaponType.Mortar,
      { x: 0, y: 200, z: 0 }, { x: 1, y: 0.2, z: 0 }, { x: 0, y: 0, z: 0 });
    const rec = [...recs(room).values()][0]!;
    expect(rec.p.age).toBe(0);
    expect(rec.p.vel.y).toBeCloseTo(rec.birth.v[1], 9);
  });
});
