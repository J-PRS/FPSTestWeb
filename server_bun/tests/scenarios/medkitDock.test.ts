import { describe, it, expect } from 'bun:test';
import { mkRoom, freeze, step, twoPlayers, watch } from './harness.ts';
import { DEPLOY_ITEMS } from '../../../shared/deployItems.ts';
import { WeaponType } from '../../../shared/weaponTable.ts';
import type { Room } from '../../src/Room.ts';
import type { PlayerState } from '../../src/types.ts';

// Medkit dock - the thrown charge dispenser. Pin the consume economy:
// team gate, full-HP refusal, the 1s regen cadence, dry death, and the
// cap-1 recycle. The design conversation (user 2026-12-18): UT-pad
// dock, one floating charge at a time, flat-50 grabs, enemies can kill
// it but never use it.
const DEF = DEPLOY_ITEMS.medkit;
const ARM_TICKS = Math.ceil(DEF.armS! / 0.05) + 2;

function plantAt(room: Room, a: PlayerState, pos = { x: 2, y: 30, z: 0 }): void {
  const v = room.deployables.handleDeploy(a.id, 'medkit', pos);
  expect(v).toBeTypeOf('number');
}

function items(room: Room): { id: number; medkitCharges?: number }[] {
  return [...(room.deployables as unknown as { items: Map<number, { id: number; medkitCharges?: number }> }).items.values()];
}

function armTdm(): [Room, PlayerState, PlayerState] {
  const room = mkRoom({ bots: 2 }, 'tdm');
  const [a, b] = twoPlayers(room);
  // Force opposing teams - tdm assignment is a seeded roll.
  a.team = 'alpha';
  b.team = 'bravo';
  freeze(room, a.id, { x: 0, y: 30, z: 0 });
  freeze(room, b.id, { x: 6, y: 30, z: 0 });
  return [room, a, b];
}

describe('scenario: medkit dock', () => {
  it('a hurt teammate inside the sphere consumes the charge for exactly chargeHeal', () => {
    const [room, a] = armTdm();
    plantAt(room, a);
    step(room, ARM_TICKS); // arm at full HP - the gate refuses, nothing spent yet
    a.health = a.maxHealth - 80;
    const before = a.health;
    // Standing at x=0, dock at x=2 - inside the 2.4 sphere.
    step(room, 2);
    expect(a.health).toBe(before + DEF.chargeHeal!);
    expect(items(room)[0]?.medkitCharges).toBe(DEF.charges! - 1);
  });

  it('the consume broadcasts medkitUse with the remaining count', () => {
    const [room, a] = armTdm();
    const w = watch(room);
    plantAt(room, a);
    a.health = 10;
    step(room, ARM_TICKS + 2);
    expect(w.count('medkitUse')).toBe(1);
    const msg = w.msgs.find((m) => m.type === 'medkitUse') as { left: number; pid: string } | undefined;
    expect(msg?.left).toBe(DEF.charges! - 1);
    expect(msg?.pid).toBe(a.id);
  });

  it('a full-HP body never consumes - the hog gate is being hurt', () => {
    const [room, a] = armTdm();
    plantAt(room, a);
    a.health = a.maxHealth;
    step(room, ARM_TICKS + 10);
    expect(items(room)[0]?.medkitCharges).toBeUndefined(); // never spent
  });

  it('an enemy in the sphere cannot use it (tdm)', () => {
    const [room, a, b] = armTdm();
    plantAt(room, a);
    freeze(room, b.id, { x: 2.5, y: 30, z: 0 }); // right on top of the dock
    b.health = 10;
    step(room, ARM_TICKS + 10);
    expect(b.health).toBe(10);
    expect(items(room)[0]?.medkitCharges).toBeUndefined();
  });

  it('a teammate CAN use it (same team, not the owner)', () => {
    const [room, a, b] = armTdm();
    b.team = 'alpha'; // same side as the planter
    plantAt(room, a);
    freeze(room, b.id, { x: 2.5, y: 30, z: 0 });
    b.health = 10;
    step(room, ARM_TICKS + 2);
    expect(b.health).toBe(10 + DEF.chargeHeal!);
  });

  it('teamless rooms are owner-only - the other body is refused even hurt', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [a, b] = twoPlayers(room);
    a.team = undefined;
    b.team = undefined;
    freeze(room, a.id, { x: 0, y: 30, z: 0 });
    freeze(room, b.id, { x: 2.5, y: 30, z: 0 });
    plantAt(room, a);
    b.health = 10;
    step(room, ARM_TICKS + 10);
    expect(b.health).toBe(10);
    // ...but the owner can, once hurt.
    a.health = 10;
    step(room, 2);
    expect(a.health).toBe(10 + DEF.chargeHeal!);
  });

  it('one charge at a time - a second grab inside the regen window is refused', () => {
    const [room, a] = armTdm();
    plantAt(room, a);
    a.health = 10;
    step(room, ARM_TICKS + 2);
    const afterFirst = a.health;
    expect(afterFirst).toBe(10 + DEF.chargeHeal!);
    // Hurt again immediately and stand still: inside regenS nothing happens.
    a.health = 10;
    step(room, Math.floor((DEF.chargeRegenS! - 0.3) / 0.05));
    expect(a.health).toBe(10);
    // Past the regen beat the next charge materializes and serves.
    step(room, Math.ceil(0.5 / 0.05) + 2);
    expect(a.health).toBe(10 + DEF.chargeHeal!);
    expect(items(room)[0]?.medkitCharges).toBe(DEF.charges! - 2);
  });

  it('the dock dies dry after the last charge - silent removal', () => {
    const [room, a] = armTdm();
    plantAt(room, a);
    step(room, ARM_TICKS); // arm first - full HP, nothing spent
    for (let i = 0; i < DEF.charges!; i += 1) {
      a.health = 10;
      step(room, Math.ceil((DEF.chargeRegenS! + 0.2) / 0.05) + 2);
    }
    expect(items(room).length).toBe(0);
  });

  it('cap 1 recycles the old dock when the replacement seats', () => {
    const [room, a] = armTdm();
    plantAt(room, a);
    a.beltCharges = 10;
    plantAt(room, a, { x: 8, y: 30, z: 0 });
    expect(items(room).length).toBe(1);
  });

  it('an enemy shell aimed at the dock detonates on it - walk-through for bodies, not for ordnance', () => {
    const [room, a, b] = armTdm();
    plantAt(room, a);
    const mk = items(room)[0]!;
    const full = (room.deployables as unknown as { items: Map<number, { hp: number; pos: { x: number; y: number; z: number } }> }).items.get(mk.id)!;
    // Bravo fires a disc level at the hull from 8m out. The dock is in the
    // shell-contact lane (hullCols): without it the disc phases through the
    // walk-through body and pops on terrain behind - zero damage ever.
    room.projectiles.spawn(b.id, WeaponType.Disc,
      { x: full.pos.x - 8, y: full.pos.y + 0.6, z: full.pos.z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    step(room, 30);
    // One disc hurts it but never one-shots: hp 60 vs the disc's blast line
    // is the spec'd calibration (heavy ordnance is the delete key).
    expect(full.hp).toBeLessThan(DEF.hp);
    expect(full.hp).toBeGreaterThan(0);
  });

  it('the plant is refused on a dry belt (cost 3)', () => {
    const [room, a] = armTdm();
    a.beltCharges = DEF.cost - 1;
    const v = room.deployables.handleDeploy(a.id, 'medkit', { x: 2, y: 30, z: 0 });
    expect(v).toBe('drybelt');
    expect(items(room).length).toBe(0);
  });
});
