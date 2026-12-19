import { describe, it, expect } from 'bun:test';
import { WeaponType, BELT_MAX, beltThrowCost, PROJVAR_TIPPED, getWeaponStats } from '../../../shared/weapons.ts';
import { mkRoom, pin, freeze, step, twoPlayers } from './harness.ts';
import type { Room } from '../../src/Room.ts';
import type { PlayerState } from '../../src/types.ts';

// Impact-into-longbow tip chamber (stats.loadable.tip): the inverted twin
// of javelin-into-bolt. NO substitution - the host spawns its own arrow
// stamped PROJVAR_TIPPED; the payload rides the variant: impact-nade blast
// at the death site, plus a flat direct addition on top of charge scaling.
const IMP = WeaponType.ImpactGrenade;
const BOW = WeaponType.Longbow;
const COST = beltThrowCost(IMP);

function projs(room: Room): { weaponType: number; variant?: number; directBonus?: number }[] {
  return [...(room.projectiles as unknown as { projs: Map<string, { weaponType: number; variant?: number; directBonus?: number }> }).projs.values()];
}

function arm(): [Room, PlayerState] {
  const room = mkRoom({ bots: 2 }, 'tdm');
  const [a] = twoPlayers(room);
  pin(room, a.id, { x: 0, y: 31, z: 0 });
  a.weapon = BOW;
  return [room, a];
}

function load(room: Room, a: PlayerState): void {
  room.messages.handleMessage(a.id, { type: 'loadItem', weaponType: IMP } as never);
}

function fire(room: Room, a: PlayerState, wt = BOW, dir = { x: 1, y: 0, z: 0 }): void {
  room.messages.handleMessage(a.id, {
    type: 'shotFired', weaponType: wt, dir,
  } as never);
}

// Dirt shot: the tip pops where the arrow DIES, so a flat loose past an
// off-axis victim proves nothing - it pops a hundred meters downrange.
// Aim into the terrain just past the victim's line: the blast site lands
// inside the 5m envelope while the shaft itself never nears the body.
describe('scenario: impact grenade tipped onto longbow arrow', () => {
  it('the belt press pays a charge and chambers the tip', () => {
    const [room, a] = arm();
    const belt = a.beltCharges;
    load(room, a);
    expect(a.loadedShell).toBe(IMP);
    expect(a.beltCharges).toBe(belt - COST);
  });

  it('a second press unloads and refunds the charge', () => {
    const [room, a] = arm();
    const belt = a.beltCharges;
    load(room, a); load(room, a);
    expect(a.loadedShell).toBeUndefined();
    expect(a.beltCharges).toBe(Math.min(BELT_MAX, belt));
  });

  it('the load is refused when the bow is not drawn', () => {
    const [room, a] = arm();
    a.weapon = WeaponType.Disc;
    const belt = a.beltCharges;
    load(room, a);
    expect(a.loadedShell).toBeUndefined();
    expect(a.beltCharges).toBe(belt);
  });

  it('the next bow fire spawns a LONGBOW arrow stamped tipped - no substitution', () => {
    const [room, a] = arm();
    load(room, a);
    fire(room, a);
    const spawned = projs(room);
    expect(spawned.length).toBe(1);
    expect(spawned[0]!.weaponType).toBe(BOW);
    expect(spawned[0]!.variant).toBe(PROJVAR_TIPPED);
    expect(a.loadedShell).toBeUndefined();
  });

  it('the flat direct rides the dmgMult: charge-scaled base plus flat/row', () => {
    const [room, a] = arm();
    load(room, a);
    fire(room, a);
    const spawned = projs(room);
    // No banked draw: consumeCharge reads frac 0, so the base is the
    // minDamage fraction; the tip addition is exactly 60/110 on top.
    const st = getWeaponStats(BOW)!;
    const minFrac = (st.chargeDraw?.minDamage ?? st.directDamage) / st.directDamage;
    expect(spawned[0]!.directBonus).toBeCloseTo(minFrac + 60 / st.directDamage, 3);
  });

  it('an untipped bow fire spawns the same arrow WITHOUT the variant', () => {
    const [room, a] = arm();
    fire(room, a);
    const spawned = projs(room);
    expect(spawned.length).toBe(1);
    expect(spawned[0]!.weaponType).toBe(BOW);
    expect(spawned[0]!.variant ?? 0).not.toBe(PROJVAR_TIPPED);
  });

  it('a different weapon fires its own shell and keeps the chamber', () => {
    const [room, a] = arm();
    load(room, a);
    fire(room, a, WeaponType.Disc);
    const spawned = projs(room);
    expect(spawned.length).toBe(1);
    expect(spawned[0]!.weaponType).toBe(WeaponType.Disc);
    expect(a.loadedShell).toBe(IMP);
  });

  it('a direct hit pays charge-scaled + flat + blast - far above the bare arrow', () => {
    const room = mkRoom({ bots: 2 }, 'tdm');
    const [a, victim] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 31, z: 0 });
    freeze(room, victim.id, { x: 8, y: 31, z: 0 }); // dead on the flight line
    a.weapon = BOW;
    victim.maxHealth = 500;
    victim.health = 500; // survive the tip - death/respawn resets the oracle
    const hpBefore = victim.health;
    load(room, a);
    fire(room, a);
    const firstDamage = (rm: Room, v: PlayerState, hp: number): number => {
      // Stop at the first payment: a lethal tipped arrow respawns the
      // victim long before a fixed multi-second soak ends, which resets
      // hp and makes a successful kill read as zero damage.
      for (let i = 0; i < 30; i += 1) {
        step(rm, 10);
        if (v.health !== hp) {return hp - v.health;}
      }
      return 0;
    };
    const tippedDmg = firstDamage(room, victim, hpBefore);
    // Bare-arrow control in a second room, identical staging: the same
    // direct hit WITHOUT the chamber pays only the charge-scaled shaft.
    const room2 = mkRoom({ bots: 2 }, 'tdm');
    const [a2, victim2] = twoPlayers(room2);
    freeze(room2, a2.id, { x: 0, y: 31, z: 0 });
    freeze(room2, victim2.id, { x: 8, y: 31, z: 0 });
    a2.weapon = BOW;
    victim2.maxHealth = 500;
    victim2.health = 500;
    const hpBefore2 = victim2.health;
    fire(room2, a2);
    const bareDmg = firstDamage(room2, victim2, hpBefore2);
    // The tip's payload is unambiguous: flat 60 direct + up to 20 blast
    // on top of the shaft. bareDmg is the shaft alone (~25 undrawn).
    expect(bareDmg).toBeGreaterThan(0);
    expect(tippedDmg).toBeGreaterThan(bareDmg + 50); // flat alone is 60; blast is gravy
  });

  it('a bystander off the flight line eats splash ONLY in the tipped room', () => {
    // The flat/direct gap above can't prove the blast ran - a direct-hit
    // victim's splash exclusion is blast machinery either way. A third
    // body 3m off the shaft line has no kinetic explanation: any damage
    // they take is the tip's 20/5m pop, full stop.
    // dm is free-for-all: every seat is an enemy, no team-parity puzzle
    // (tdm seats alternate alpha/bravo and the first draft's bystander
    // landed on the shooter's own team - friendly immunity ate the
    // splash and the pin convicted the wrong thing). Exactly three bots
    // so no unfrozen spare contaminates the victim-health ledger.
    const room = mkRoom({ bots: 3 }, 'dm');
    const ps = [...room.players.getAllPlayers().values()];
    const [a, victim, bystander] = ps as [PlayerState, PlayerState, PlayerState];
    freeze(room, a.id, { x: 0, y: 31, z: 0 });
    freeze(room, victim.id, { x: 8, y: 31, z: 0 });
    freeze(room, bystander.id, { x: 8, y: 31, z: 3 });
    a.weapon = BOW;
    const byHp = bystander.health;
    load(room, a);
    fire(room, a);
    for (let i = 0; i < 200; i += 1) {step(room, 10);}
    expect(bystander.health).toBeLessThan(byHp);

    const room2 = mkRoom({ bots: 3 }, 'dm');
    const ps2 = [...room2.players.getAllPlayers().values()];
    const [a2, victim2, bystander2] = ps2 as [PlayerState, PlayerState, PlayerState];
    freeze(room2, a2.id, { x: 0, y: 31, z: 0 });
    freeze(room2, victim2.id, { x: 8, y: 31, z: 0 });
    freeze(room2, bystander2.id, { x: 8, y: 31, z: 3 });
    a2.weapon = BOW;
    const byHp2 = bystander2.health;
    fire(room2, a2);
    for (let i = 0; i < 200; i += 1) {step(room2, 10);}
    expect(bystander2.health).toBe(byHp2);
  });

  it('a WHIFFED tipped arrow blasts on terrain contact - no planting (audit: the plants lane smuggled the payload into the dirt)', () => {
    // The longbow row carries plants:12 - before the fix, terrain contact
    // planted the arrow like any other and the grenade never popped.
    // Steep down-angle loose: the shaft dies in the dirt meters out, the
    // frozen enemy well off the descent line eats 20/5m or nothing.
    const room = mkRoom({ bots: 2 }, 'dm');
    const [a, victim] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 31, z: 0 });
    freeze(room, victim.id, { x: 2.5, y: 31, z: 3.5 }); // ~4.3m off the descent line, inside the blast envelope of the landing scar
    a.weapon = BOW;
    const hpBefore = victim.health;
    load(room, a);
    fire(room, a, BOW, { x: 0.2, y: -0.98, z: 0 });
    for (let i = 0; i < 200; i += 1) {step(room, 10);}
    expect(victim.health).toBeLessThan(hpBefore);
  });

  it('control: an untipped whiff plants silently - the dirt eats it, no blast', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const [a, victim] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 31, z: 0 });
    freeze(room, victim.id, { x: 2.5, y: 31, z: 3.5 });
    a.weapon = BOW;
    const hpBefore = victim.health;
    fire(room, a, BOW, { x: 0.2, y: -0.98, z: 0 });
    for (let i = 0; i < 200; i += 1) {step(room, 10);}
    expect(victim.health).toBe(hpBefore);
  });
});
