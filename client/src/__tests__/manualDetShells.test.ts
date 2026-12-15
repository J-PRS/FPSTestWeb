import { describe, expect, it } from 'vitest';
import { ownLiveManualShells } from '../game/combat/projectiles.js';
import type { Projectile } from '../projectiles/Projectile.js';
import { WeaponType } from '../../../shared/weapons.js';

function shell(row: Partial<Projectile>): Projectile {
  return {
    exploded: false,
    dead: false,
    shooterId: null,
    config: { weaponType: WeaponType.Hornet },
    ...row,
  } as Projectile;
}

describe('manual-detonation shell ownership', () => {
  it('predicts only the local player\'s live hornet shells', () => {
    const own = shell({});
    const remote = shell({ shooterId: 'remote-player' });
    const dead = shell({ dead: true });
    const exploded = shell({ exploded: true });
    const wrongWeapon = shell({ config: { weaponType: WeaponType.Sticky } as Projectile['config'] });

    expect(ownLiveManualShells([own, remote, dead, exploded, wrongWeapon], WeaponType.Hornet)).toEqual([own]);
  });
});
