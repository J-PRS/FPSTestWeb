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

  it('a fresh trigger press on a dry mag detonates and reloads like the reload key', () => {
    const calls: Array<{ wt: number; cycling: boolean | undefined }> = [];
    const p = hornetPlayer(calls);
    p.input.reloadPending = false;
    // Dry the mag: six shots worth of spend leaves the pool empty.
    const nowS = performance.now() / 1000;
    for (let i = 0; i < 6; i += 1) {spendAmmo(p.ammoPool, WeaponType.Hornet, nowS);}
    p.input.firePending = true; // the press edge - mouseHeld stays false
    fireWeapons(p);
    expect(calls).toEqual([{ wt: WeaponType.Hornet, cycling: true }]);
  });

  it('the click that fires the LAST round shoots but does not detonate', () => {
    const calls: Array<{ wt: number; cycling: boolean | undefined }> = [];
    const fired: number[] = [];
    const p = hornetPlayer(calls);
    p.input.reloadPending = false;
    const nowS = performance.now() / 1000;
    for (let i = 0; i < 5; i += 1) {spendAmmo(p.ammoPool, WeaponType.Hornet, nowS);} // one round left
    p.fireTimer = 0;
    p.input.firePending = true;
    p.pos = { clone: (): unknown => ({}) } as unknown as Player['pos'];
    p.vel = { clone: (): unknown => ({}) } as unknown as Player['vel'];
    p.getAimDir = (): Player['pos'] => ({}) as Player['pos'];
    // The real fire path spends the round inside onWeaponFire - mirror it.
    p.onWeaponFire = (def): void => { fired.push(def.weaponType); spendAmmo(p.ammoPool, def.weaponType, performance.now() / 1000); };
    fireWeapons(p);
    expect(fired).toEqual([WeaponType.Hornet]);
    expect(calls).toEqual([]); // no det/reload edge off the same click
  });

  it('a held autofire trigger on a dry mag does NOT detonate', () => {
    const calls: Array<{ wt: number; cycling: boolean | undefined }> = [];
    const p = hornetPlayer(calls);
    p.input.reloadPending = false;
    const nowS = performance.now() / 1000;
    for (let i = 0; i < 6; i += 1) {spendAmmo(p.ammoPool, WeaponType.Hornet, nowS);}
    p.input.mouseHeld = true; // held through the dry-out - no press edge
    fireWeapons(p);
    expect(calls).toEqual([]);
  });
});
