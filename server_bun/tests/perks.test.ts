import { describe, it, expect } from 'bun:test';
import { PERKS, PERK_ORDER, perkMods, perkModsReadonly, effectiveResist, isPerkId, chamberedEligible, projectileInherit, type PerkId, type PerkMods } from '../../shared/perks.ts';

// The perk table is server-enforced economy: the wire validator gates
// join.perk through isPerkId, applyDamage reads effectiveResist, the
// heal cap reads maxHealth. A drifted row silently buffs or dead-perks
// a loadout - pin the contract both ends share.

// Derived from the ZERO row - a new mod key can never drift past this list.
const MOD_KEYS = Object.keys(perkMods('none')) as (keyof PerkMods)[];

describe('perks', () => {
  it('PERK_ORDER covers every PerkId exactly once', () => {
    expect(PERK_ORDER.length).toBe(Object.keys(PERKS).length);
    expect(new Set(PERK_ORDER).size).toBe(PERK_ORDER.length);
    for (const id of Object.keys(PERKS)) {
      expect(PERK_ORDER, id).toContain(id as PerkId);
    }
  });

  it('every mod field is a finite number within sane economy bounds', () => {
    for (const [id, p] of Object.entries(PERKS)) {
      for (const [k, v] of Object.entries(p.mods)) {
        expect(MOD_KEYS as readonly string[], `${id}.${k} is not a known mod`).toContain(k);
        expect(Number.isFinite(v as number), `${id}.${k}`).toBe(true);
        expect(v as number, `${id}.${k}`).toBeGreaterThanOrEqual(0);
        // Multipliers must stay inside a sane band - a 0 or 5x modifier
        // is a balance typo, not a perk.
        if (k !== 'maxHealth' && k !== 'regen' && k !== 'regenRamp' && k !== 'damageResist' && k !== 'fallSoak' && k !== 'jumpstart' && k !== 'platingPer' && k !== 'hpPlating' && k !== 'projSpeedCap') {
          expect(v as number, `${id}.${k}`).toBeLessThanOrEqual(3);
        }
        if (k === 'damageResist') {expect(v as number).toBeLessThan(1);}
      }
    }
  });

  it('perkMods: unknown/absent ids fall back to the ZERO row, never null', () => {
    const zero = perkMods('none');
    // platingPer is a divisor (10), not a multiplier - its neutral row
    // is neither 0 nor 1, so it gets its own case.
    const ADDITIVE = new Set(['maxHealth', 'regen', 'regenRamp', 'damageResist', 'meleeHeal', 'fallSoak', 'jumpstart', 'hpPlating', 'projSpeedCap', 'singleChamber', 'flyRamp', 'energyPerHit', 'fullInheritance', 'precog']);
    for (const k of MOD_KEYS) {
      expect(zero[k], k).toBe(k === 'platingPer' ? 10 : (ADDITIVE.has(k) ? 0 : 1));
    }
    expect(perkMods(undefined)).toEqual(zero);
    expect(perkMods(null)).toEqual(zero);
    expect(perkMods('goblin')).toEqual(zero);
    expect(perkMods('')).toEqual(zero);
    // A real perk fills its mods over the zero base.
    const p = perkMods('armored');
    expect(p.damageResist).toBe(0.4);
    expect(p.jetDrain).toBe(1); // untouched keys stay at the neutral 1
  });

  it('perkMods returns a fresh copy - mutating it cannot corrupt the table', () => {
    const a = perkMods('armored');
    a.damageResist = 99;
    expect(perkMods('armored').damageResist).toBe(0.4);
  });

  it('perkModsReadonly shares one frozen row while public copies stay mutable', () => {
    const canonical = perkModsReadonly('armored', 'airtank');
    expect(perkModsReadonly('armored', 'airtank')).toBe(canonical);
    expect(Object.isFrozen(canonical)).toBe(true);
    const scratch = perkMods('armored', 'airtank');
    expect(scratch).not.toBe(canonical);
    expect(scratch).toEqual(canonical);
    scratch.damageResist = 99;
    expect(perkModsReadonly('armored', 'airtank').damageResist).toBe(0.4);
  });

  it('plated resist only counts below 20% max health - the underdog plate', () => {
    const mods = perkMods('armored');
    expect(effectiveResist(mods, 19, 100)).toBe(0.4);
    expect(effectiveResist(mods, 20, 100)).toBe(0); // at the line: healthy
    expect(effectiveResist(mods, 100, 100)).toBe(0);
    expect(effectiveResist(perkMods('none'), 10, 100)).toBe(0);
  });

  it('isPerkId gates the wire: every union member in, junk out', () => {
    for (const id of Object.keys(PERKS)) {expect(isPerkId(id)).toBe(true);}
    expect(isPerkId('god')).toBe(false);
    expect(isPerkId('')).toBe(false);
    expect(isPerkId(undefined)).toBe(false);
    expect(isPerkId(3)).toBe(false);
    expect(isPerkId('PLATED')).toBe(false); // case-sensitive ids
  });

  it('Disc Jockey gives every projectile full shooter-velocity inheritance', () => {
    expect(projectileInherit(0, perkMods('none'))).toBe(0);
    expect(projectileInherit(0.5, perkMods('none'))).toBe(0.5);
    expect(projectileInherit(0, perkMods('discJockey'))).toBe(0);
    expect(projectileInherit(0.5, perkMods('discJockey'))).toBe(1);
    expect(projectileInherit(undefined, perkMods('none'), 0)).toBe(0);
  });
});

describe('chambered eligibility', () => {
  it('burst fans are never chambered - a volley is already nine shells', () => {
    // flak (1.2s refire, burst 9) faded its own siblings at the muzzle.
    expect(chamberedEligible(1.2, 9)).toBe(false);
    expect(chamberedEligible(1.2)).toBe(true);   // burst defaults single
    expect(chamberedEligible(0.2)).toBe(false);  // sub-interval stays exempt
    expect(chamberedEligible(undefined)).toBe(true); // unknown weapons: old behavior
  });
});

describe('sharpshooter/bombardier blast pairing', () => {
  it('the direct-damage mod is inert on blast-less shells, live on blast shells', async () => {
    const { shellDamage } = await import('../src/serverAttacks.ts');
    const { getWeaponStats, WeaponType } = await import('../../shared/weapons.ts');
    const sharp = perkMods('sharpshooter');
    const bomb = perkMods('bombardier');
    const none = perkMods('none');
    const chain = getWeaponStats(WeaponType.Chaingun)!;
    const disc = getWeaponStats(WeaponType.Disc)!;
    // Chaingun: zero blast radius - no tradeoff exists, so neither the
    // sharpshooter bonus nor the bombardier penalty may move the number.
    expect(shellDamage(WeaponType.Chaingun, undefined, chain, sharp, {}))
      .toBe(shellDamage(WeaponType.Chaingun, undefined, chain, none, {}));
    expect(shellDamage(WeaponType.Chaingun, undefined, chain, bomb, {}))
      .toBe(shellDamage(WeaponType.Chaingun, undefined, chain, none, {}));
    // Disc: the tradeoff is real - direct line pays x1.2 / x0.75.
    expect(shellDamage(WeaponType.Disc, undefined, disc, sharp, {}))
      .toBeCloseTo(shellDamage(WeaponType.Disc, undefined, disc, none, {}) * 1.2, 5);
    expect(shellDamage(WeaponType.Disc, undefined, disc, bomb, {}))
      .toBeCloseTo(shellDamage(WeaponType.Disc, undefined, disc, none, {}) * 0.75, 5);
    // Nominal splash is not a tradeoff: plasma gun (2.5m) and lightning
    // (1.6m) read as free buffs at the zero gate - the tradeoff needs a
    // real radius to lose, so both sit inert under the 4m floor.
    const plasma = getWeaponStats(WeaponType.PlasmaGun)!;
    expect(shellDamage(WeaponType.PlasmaGun, undefined, plasma, sharp, {}))
      .toBe(shellDamage(WeaponType.PlasmaGun, undefined, plasma, none, {}));
    const plasmaCannon = getWeaponStats(WeaponType.PlasmaCannon)!;
    expect(shellDamage(WeaponType.PlasmaCannon, undefined, plasmaCannon, sharp, {}))
      .toBeCloseTo(shellDamage(WeaponType.PlasmaCannon, undefined, plasmaCannon, none, {}) * 1.2, 5);
  });
});
