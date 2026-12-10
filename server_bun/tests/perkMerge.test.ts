import { describe, it, expect } from 'bun:test';
import { perkMods, mergeMods, type PerkMods } from '../../shared/perks.ts';

// Two-perk merge spec (_docs/2026-12-10_TWO_PERKS_PLAN.md step 1):
// multipliers multiply, additives add, off=0 behaviors take max,
// divisor/cap fields take min-nonzero. Single-arg perkMods must stay
// byte-for-byte the pre-two-perk behavior or every pinned scenario
// (regenHeal, fallDamage, chambered, ...) silently re-baselines.

describe('perkMods two-slot merge', () => {
  it('single-arg and none/duplicate second slots are exactly the old behavior', () => {
    expect(perkMods('armored')).toEqual(perkMods('armored', 'none'));
    expect(perkMods('armored')).toEqual(perkMods('armored', undefined));
    expect(perkMods('armored')).toEqual(perkMods('armored', null));
    // Same id in both slots collapses - a doubled pick must not double-dip.
    expect(perkMods('armored')).toEqual(perkMods('armored', 'armored'));
    // Slot order is irrelevant to the merged numbers.
    expect(perkMods('armored', 'airtank')).toEqual(perkMods('airtank', 'armored'));
    // 'none' in slot 1 with a real perk in slot 2 reads the perk.
    expect(perkMods('none', 'airtank').energyMax).toBe(1.5);
  });

  it('multipliers multiply - sharpshooter+bombardier cancels toward mush', () => {
    const m = perkMods('sharpshooter', 'bombardier');
    expect(m.directDamage).toBeCloseTo(1.2 * 0.75, 6);
    expect(m.aoeRadius).toBeCloseTo(0.6 * 1.4, 6);
  });

  it('additive fields add - maxHealth/regen/jumpstart/fallSoak stack', () => {
    // No current pair shares an additive field, so spec it through
    // mergeMods directly - the table rows are not the contract, the RULE is.
    const a: PerkMods = { ...perkMods('none'), maxHealth: 25, regen: 1, jumpstart: 8, fallSoak: 20 };
    const b: PerkMods = { ...perkMods('none'), maxHealth: 10, regen: 2, jumpstart: 4, fallSoak: 5 };
    const m = mergeMods(a, b);
    expect(m.maxHealth).toBe(35);
    expect(m.regen).toBe(3);
    expect(m.jumpstart).toBe(12);
    expect(m.fallSoak).toBe(25);
  });

  it('energy pool + regen multiply across slots - airtank+overcharge', () => {
    const m = perkMods('airtank', 'overcharge');
    expect(m.energyMax).toBeCloseTo(1.5, 6); // untouched second slot stays neutral
    expect(m.energyRegen).toBeCloseTo(1.5, 6);
  });

  it('divisor/cap fields take min-nonzero - zero means OFF, never wins', () => {
    const a: PerkMods = { ...perkMods('none'), hpPlating: 50, projSpeedCap: 120 };
    const z = perkMods('none'); // hpPlating 0, projSpeedCap 0 - both "off"
    const m = mergeMods(a, z);
    expect(m.hpPlating).toBe(50);   // the off slot must not erase the on one
    expect(m.projSpeedCap).toBe(120);
    // Two real values: smaller (stronger) wins.
    const b: PerkMods = { ...perkMods('none'), hpPlating: 75, projSpeedCap: 100 };
    const m2 = mergeMods(a, b);
    expect(m2.hpPlating).toBe(50);
    expect(m2.projSpeedCap).toBe(100);
  });

  it('platingPer divisor: the 10-neutral row neither dilutes nor doubles', () => {
    const z = perkMods('none');
    expect(mergeMods(z, z).platingPer).toBe(10);
    const a: PerkMods = { ...z, platingPer: 5 };
    expect(mergeMods(a, z).platingPer).toBe(5);
    expect(mergeMods(z, a).platingPer).toBe(5);
    const b: PerkMods = { ...z, platingPer: 8 };
    expect(mergeMods(a, b).platingPer).toBe(5); // smaller divisor = stronger
  });

  it('chambered flags take max - either slot can grant the behavior', () => {
    const m = perkMods('chambered', 'slugger');
    expect(m.singleChamber).toBe(1);
    expect(m.flyRamp).toBe(1);
    expect(m.projSpeedCap).toBe(120); // slugger survives the merge
  });

  it('merged copies are fresh - mutating one cannot corrupt the table', () => {
    const m = perkMods('armored', 'airtank');
    m.damageResist = 99;
    expect(perkMods('armored', 'airtank').damageResist).toBe(0.4);
  });
});
