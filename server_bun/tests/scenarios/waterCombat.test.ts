import { describe, it, expect } from 'bun:test';
import { WeaponType, getWeaponStats } from '../../../shared/weapons.ts';
import { aoeDamage } from '../../../shared/combat.ts';
import { WATER_KINETIC_TAKEN } from '../../../shared/deployItems.ts';
import { mkRoom, step, pin } from './harness.ts';
import type { Room } from '../../src/Room.ts';

// Water combat rules (design 2026-12-19): water carries the blast shock
// (UNDEX measurements: pressure falloff with radius is far slower than in
// air), so a blast detonating inside a dome pays its FULL envelope to every
// submerged victim - no banded falloff. Kinetic damage goes the other way:
// rounds disintegrate within a meter or two of water, so direct (non-blast)
// payments on a submerged victim halve. Both rules are membership tests,
// not depth gradients - deliberate simplification of the surface-cutoff
// physics, per the design discussion.

function plantDome(room: Room, owner: string, pos = { x: 0, y: 29.5, z: 0 }): void {
  const p = room.players.getPlayer(owner)!;
  p.beltCharges = 99;
  expect(room.deployables.handleDeploy(owner, 'watersphere', pos)).toBeTypeOf('number');
  step(room, 20); // arm time
  expect(room.deployables.waterDomes().length).toBe(1);
}

function staged(): Room {
  const room = mkRoom({}, 'tdm');
  room.players.addPlayer('shooter', 'alpha', 'none', 'medium');
  room.players.addPlayer('victim', 'bravo', 'none', 'medium');
  pin(room, 'shooter', { x: -8, y: 31, z: 0 });
  return room;
}

function hp(room: Room, id: string): number {
  return room.players.getPlayer(id)!.health;
}

describe('scenario: water blast flat-shock', () => {
  it('a blast inside the dome pays the full envelope to a submerged victim, banded falloff to a dry one', () => {
    const stats = getWeaponStats(WeaponType.RocketLauncher);
    const base = stats.directDamage || stats.aoeDamage;
    // Victim at 0.7 of the blast radius - mid outer band, dry pay is 25%.
    const victimPos = { x: stats.aoeRadius * 0.7, y: 31, z: 0 };

    // Wet: dome planted, victim standing in it.
    const wet = staged();
    pin(wet, 'victim', victimPos);
    plantDome(wet, 'shooter');
    const wetBefore = hp(wet, 'victim');
    wet.messages.serverBlast('shooter', { x: 0, y: 30, z: 0 }, WeaponType.RocketLauncher, null);
    const wetDelta = wetBefore - hp(wet, 'victim');

    // Dry control: identical geometry, no dome.
    const dry = staged();
    pin(dry, 'victim', victimPos);
    const dryBefore = hp(dry, 'victim');
    dry.messages.serverBlast('shooter', { x: 0, y: 30, z: 0 }, WeaponType.RocketLauncher, null);
    const dryDelta = dryBefore - hp(dry, 'victim');

    const dist = stats.aoeRadius * 0.7;
    expect(dryDelta).toBe(aoeDamage(base, dist, stats.aoeRadius, stats.aoeScales));
    expect(dryDelta).toBeLessThan(base);
    expect(wetDelta).toBe(base); // full envelope, no falloff
  });

  it('a dry victim inside the blast radius still pays banded falloff when the blast is wet', () => {
    const stats = getWeaponStats(WeaponType.RocketLauncher);
    const base = stats.directDamage || stats.aoeDamage;
    const room = staged();
    // Victim near the dome rim where the surface dips low: at 6.5m
    // horizontal the water surface is ~32.1 - a body at y 33 is dry but
    // still well inside the blast radius. The flat rule must not leak
    // onto dry bodies, even with a wet pop.
    pin(room, 'victim', { x: 6.5, y: 33, z: 0 });
    plantDome(room, 'shooter');
    const before = hp(room, 'victim');
    room.messages.serverBlast('shooter', { x: 0, y: 30, z: 0 }, WeaponType.RocketLauncher, null);
    const dist = Math.hypot(6.5, 3);
    expect(before - hp(room, 'victim')).toBe(aoeDamage(base, dist, stats.aoeRadius, stats.aoeScales));
  });
});

describe('scenario: water kinetic tax', () => {
  it('direct hitscan damage on a submerged victim halves vs the dry control', () => {
    const wet = staged();
    pin(wet, 'victim', { x: 0, y: 31, z: 0 });
    plantDome(wet, 'shooter');
    const wetBefore = hp(wet, 'victim');
    wet.messages.botAttack('shooter', 'victim', WeaponType.Chaingun);
    const wetDelta = wetBefore - hp(wet, 'victim');

    const dry = staged();
    pin(dry, 'victim', { x: 0, y: 31, z: 0 });
    const dryBefore = hp(dry, 'victim');
    dry.messages.botAttack('shooter', 'victim', WeaponType.Chaingun);
    const dryDelta = dryBefore - hp(dry, 'victim');

    expect(dryDelta).toBeGreaterThan(0);
    expect(wetDelta / dryDelta).toBeGreaterThan(WATER_KINETIC_TAKEN - 0.06);
    expect(wetDelta / dryDelta).toBeLessThan(WATER_KINETIC_TAKEN + 0.06);
  });
});

describe('scenario: water lightning discharge', () => {
  function beamAt(room: Room, shooterId: string, at: { x: number; y: number; z: number }): void {
    const eye = room.players.getPlayer(shooterId)!.position;
    const dir = { x: at.x - eye.x, y: at.y - eye.y, z: at.z - eye.z };
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    room.messages.handleMessage(shooterId, {
      type: 'shotFired',
      weaponType: WeaponType.Lightning,
      dir: { x: dir.x / len, y: dir.y / len, z: dir.z / len },
    } as never);
  }

  it('a beam striking the dome electrifies the submerged and dies at the surface', () => {
    const room = mkRoom({}, 'dm');
    room.players.addPlayer('shooter', 'alpha', 'none', 'light');
    room.players.addPlayer('victim', 'bravo', 'none', 'medium');
    room.players.addPlayer('bystander', 'bravo', 'none', 'medium');
    pin(room, 'shooter', { x: -20, y: 40, z: 0 });
    pin(room, 'victim', { x: 0, y: 31, z: 0 });      // submerged mid-dome
    pin(room, 'bystander', { x: 15, y: 31, z: 0 });  // dry, behind the dome
    plantDome(room, 'shooter');
    const vb = hp(room, 'victim');
    const bb = hp(room, 'bystander');
    beamAt(room, 'shooter', { x: 5, y: 31, z: 0 });
    expect(vb - hp(room, 'victim')).toBeGreaterThan(0);
    expect(bb - hp(room, 'bystander')).toBe(0);
  });

  it('firing from inside the water discharges into the shooter too', () => {
    const room = mkRoom({}, 'dm');
    room.players.addPlayer('shooter', 'alpha', 'none', 'light');
    room.players.addPlayer('victim', 'bravo', 'none', 'medium');
    pin(room, 'shooter', { x: 1, y: 31, z: 0 });
    pin(room, 'victim', { x: -1, y: 31, z: 0 });
    plantDome(room, 'shooter');
    const sb = hp(room, 'shooter');
    const vb = hp(room, 'victim');
    beamAt(room, 'shooter', { x: 1, y: 31, z: 30 });
    expect(sb - hp(room, 'shooter')).toBeGreaterThan(0);
    expect(vb - hp(room, 'victim')).toBeGreaterThan(0);
  });

  it('a dry victim under the beam path eats nothing - the shock is membership, not proximity', () => {
    const room = mkRoom({}, 'dm');
    room.players.addPlayer('shooter', 'alpha', 'none', 'light');
    room.players.addPlayer('victim', 'bravo', 'none', 'medium');
    pin(room, 'shooter', { x: -20, y: 40, z: 0 });
    // Outside the dome rim horizontally - the beam passes overhead but
    // only the water conducts.
    pin(room, 'victim', { x: 9, y: 31, z: 0 });
    plantDome(room, 'shooter');
    const vb = hp(room, 'victim');
    beamAt(room, 'shooter', { x: 5, y: 31, z: 0 });
    expect(vb - hp(room, 'victim')).toBe(0);
  });
});
