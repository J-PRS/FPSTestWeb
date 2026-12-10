/* perkUpdate banking semantics: stat-free perks apply mid-life, perks
 * touching survivability/economy mods bank to respawn. */
import { describe, it, expect } from 'bun:test';
import { perkBanksAtRespawn, PERKS } from '../../shared/perks.ts';

describe('perkBanksAtRespawn', (): void => {
  it('weapon-behavior perks do not bank', (): void => {
    expect(perkBanksAtRespawn('chambered')).toBe(false);
    expect(perkBanksAtRespawn('none')).toBe(false);
  });
  it('survivability/economy perks bank', (): void => {
    expect(perkBanksAtRespawn('plated')).toBe(true);      // hpPlating
    expect(perkBanksAtRespawn('featherjets')).toBe(true); // jetDrain
    expect(perkBanksAtRespawn('regenerator')).toBe(true); // regen
    expect(perkBanksAtRespawn('armored')).toBe(true);     // damageResist
  });
  it('every perk row resolves one way or the other without throwing', (): void => {
    for (const id of Object.keys(PERKS)) {
      expect(typeof perkBanksAtRespawn(id)).toBe('boolean');
    }
  });
});
