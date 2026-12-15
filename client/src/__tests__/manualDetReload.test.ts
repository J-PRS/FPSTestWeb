import { describe, expect, it } from 'vitest';
import { fireWeapons } from '../entities/playerImpulse.js';
import { widOf } from '../weapons.js';
import { WeaponType, spendAmmo } from '../../../shared/weapons.js';
import type { Player } from '../entities/Player.js';

function hornetPlayer(calls: Array<{ wt: number; cycling: boolean | undefined }>): Player {
  const wid = widOf(WeaponType.Hornet);
  return {
    isDead: false,
    throwLockT: 0,
    weaponDrawT: 0,
    armory: { secondaryWid: null, secondaryDrawT: 0 },
    appliedClass: 'light',
    input: { mouseHeld: false, firePending: false, needsRelease: false, reloadPending: true, beltHeld: false },
    fireTimer: 1,
    shootAnimTimer: 0,
    loadout: [wid],
    weaponIndex: 0,
    ammoPool: new Map(),
    onReload: (wt: number, cycling?: boolean): void => { calls.push({ wt, cycling }); },
    beltItem: 'mine',
    beltTimer: 1,
    beltCharges: 0,
    loadedShell: undefined,
    setLoadoutSlot: (): void => { throw new Error('hornet must stay shouldered on light'); },
    bowDrawWid: null,
    movement: { getState: (): Record<string, unknown> => ({}) },
  } as unknown as Player;
}

describe('manual-det reload intent', () => {
  it('still reaches the server when the hornet mag refilled under live old charges', () => {
    const calls: Array<{ wt: number; cycling: boolean | undefined }> = [];
    const p = hornetPlayer(calls);
    fireWeapons(p);
    expect(calls).toEqual([{ wt: WeaponType.Hornet, cycling: false }]);
  });

  it('a partially spent mag still starts the real reload cycle', () => {
    const calls: Array<{ wt: number; cycling: boolean | undefined }> = [];
    const p = hornetPlayer(calls);
    spendAmmo(p.ammoPool, WeaponType.Hornet, performance.now() / 1000);
    fireWeapons(p);
    expect(calls).toEqual([{ wt: WeaponType.Hornet, cycling: true }]);
  });
});
