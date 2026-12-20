import { describe, it, expect } from 'vitest';

import { PlayerLoadout, type LoadoutHost } from '../entities/playerLoadout';
import { settings } from '../core/settings';
import { widOf } from '../weapons';
import { WeaponType } from '../../../shared/weapons';
import type { PerkMods } from '../../../shared/perks';
import type { MovementController } from '../entities/movement';
import type { PlayerInput } from '../entities/player/input';
import type { PlayerModel } from '../entities/PlayerModel';
import type * as THREE from 'three';

// armorClass is the player's respawn pick; appliedClass is the tier the
// server actually seated. The remembered per-class kits are player truth -
// authority-forced runtime fallbacks must never overwrite them.
function mkHost(over: Partial<LoadoutHost>): LoadoutHost {
  return {
    perk: 'none', perk2: 'none', appliedPerk: 'none', appliedPerk2: 'none',
    mods: { jumpstart: 0 } as PerkMods,
    armorClass: 'medium', appliedClass: 'medium',
    loadout: [0, 2, 6, 7], weaponIndex: 0,
    beltItem: 'disc', sidearm: 'pistol',
    meleeFlavor: 'mace', packItem: 'turret', skill: 'dash',
    fireTimer: 0, weaponDrawT: 0,
    model: null as unknown as PlayerModel,
    scene: null as unknown as THREE.Scene,
    movement: { setSpeedScale() {}, setBody() {}, setJumpstart() {} } as unknown as MovementController,
    input: {} as unknown as PlayerInput,
    onWeaponSwitch: null,
    ...over,
  };
}

describe('banked kit install', () => {
  it('wears the seat tier cache on a respawn race, then lands the owed pick', () => {
    localStorage.clear();
    const lightningWid = widOf(WeaponType.Lightning);
    expect(PlayerLoadout.LIGHT_ONLY).toContain(lightningWid);
    const mediumKit = [1, 2, 5];
    const lightKit = [lightningWid, 2, 0];
    settings.set(PlayerLoadout.CLASS_KEY.medium, mediumKit.join(','));
    const host = mkHost({ armorClass: 'light', appliedClass: 'medium', loadout: [...mediumKit] });
    const armory = new PlayerLoadout(host);
    armory.pendingLoadout = [...lightKit];

    // The respawn wire says the classUpdate lost the race: this life is
    // medium. Wear medium's remembered kit; the light pick stays banked.
    armory.applyPendingClass('medium');
    expect(armory.pendingLoadout).toEqual(lightKit);
    expect(host.loadout).toEqual(mediumKit);
    expect(host.appliedClass).toBe('medium');
    expect(host.armorClass).toBe('light');

    // Next respawn applies the pick the server has since banked.
    armory.applyPendingClass('light');
    expect(armory.pendingLoadout).toBeNull();
    expect(host.loadout).toEqual(lightKit);
    expect(host.appliedClass).toBe('light');
  });

  it('keeps legal picks in the same install', () => {
    const host = mkHost({ armorClass: 'medium', appliedClass: 'medium' });
    const armory = new PlayerLoadout(host);
    // 0/1/2 are untiered, legal on every chassis.
    armory.pendingLoadout = [0, 2, 1];
    armory.applyPendingClass();
    expect(host.loadout).toEqual([0, 2, 1]);
  });
});

describe('unshoulderLiveSlot', () => {
  it('scrubs the LIVE kit even while a class swap is banked', () => {
    // A shotRejected class-locked must heal the gun in hand - routing the
    // write through setLoadoutSlot lands it on pendingLoadout and the live
    // slot rejects every pull forever (the prod Gonne/Lightning spam).
    const lightningWid = widOf(WeaponType.Lightning);
    const host = mkHost({ armorClass: 'heavy', appliedClass: 'light', loadout: [0, 2, 6, lightningWid] });
    const armory = new PlayerLoadout(host);
    armory.pendingLoadout = [0, 2, 6, 9];
    armory.unshoulderLiveSlot(3);
    expect(host.loadout[3]).not.toBe(lightningWid);
    expect(PlayerLoadout.lockedForClass('light', host.loadout[3]!)).toBe(false);
    expect(armory.pendingLoadout).toEqual([0, 2, 6, 9]); // banked kit untouched
  });

  it('adopts the seat tier mid-life without losing the pick', () => {
    // The shotRejected armorClass is the seat's enforced tier - when it
    // disagrees with appliedClass the slot scrub alone can't converge
    // (a light-only pick keeps rejecting all life). applyPendingClass
    // with the wire tier resyncs body and kit; armorClass keeps the pick
    // so the re-claim asks for the same tier next respawn.
    localStorage.clear();
    const lightningWid = widOf(WeaponType.Lightning);
    const mediumKit = [1, 2, 5];
    settings.set(PlayerLoadout.CLASS_KEY.medium, mediumKit.join(','));
    const host = mkHost({ armorClass: 'light', appliedClass: 'light', loadout: [0, 2, lightningWid] });
    const armory = new PlayerLoadout(host);
    armory.applyPendingClass('medium');
    expect(host.appliedClass).toBe('medium');
    expect(host.armorClass).toBe('light');
    expect(host.loadout).toEqual(mediumKit);
  });

  it('keeps authority fallbacks out of the remembered class kit', () => {
    // A class-locked reject must heal only the life in progress. Persisting
    // the fallback turned one seat/tier skew into a permanent overwrite of
    // the player's curated kit - the "weapons randomly change" report.
    localStorage.clear();
    const lightningWid = widOf(WeaponType.Lightning);
    const remembered = [0, 2, lightningWid].join(',');
    settings.set(PlayerLoadout.CLASS_KEY.light, remembered);
    const host = mkHost({ armorClass: 'light', appliedClass: 'light', loadout: [0, 2, lightningWid] });
    const armory = new PlayerLoadout(host);
    armory.unshoulderLiveSlot(2);
    expect(host.loadout[2]).not.toBe(lightningWid);
    expect(settings.get(PlayerLoadout.CLASS_KEY.light)).toBe(remembered);
  });

  it('recalls the remembered kit on the next life after a runtime scrub', () => {
    localStorage.clear();
    const lightningWid = widOf(WeaponType.Lightning);
    const remembered = [0, 2, lightningWid];
    settings.set(PlayerLoadout.CLASS_KEY.light, remembered.join(','));
    const host = mkHost({ armorClass: 'light', appliedClass: 'light', loadout: [...remembered] });
    const armory = new PlayerLoadout(host);
    armory.unshoulderLiveSlot(2);
    expect(host.loadout).not.toEqual(remembered);
    armory.applyPendingClass();
    expect(host.loadout).toEqual(remembered);
  });

  it('class hopping never re-saves a runtime-scrubbed live kit', () => {
    localStorage.clear();
    const remembered = '1,2,5';
    settings.set(PlayerLoadout.CLASS_KEY.medium, remembered);
    const host = mkHost({ armorClass: 'medium', appliedClass: 'medium', loadout: [1, 2, 5] });
    const armory = new PlayerLoadout(host);
    host.loadout = [0, 2, 6]; // authority fallback in progress, not a menu pick
    armory.setArmorClass('heavy');
    expect(settings.get(PlayerLoadout.CLASS_KEY.medium)).toBe(remembered);
  });
});

describe('weapon-switch draw cancel', () => {
  function drawnHost(loadout: number[]): { host: LoadoutHost; moveState: { bowDrawing: boolean } } {
    const moveState = { bowDrawing: true };
    const lbWid = widOf(WeaponType.Longbow);
    const host = mkHost({
      loadout,
      weaponIndex: 0,
      bowDrawWid: lbWid,
      movement: { getState: (): typeof moveState => moveState } as unknown as MovementController,
    });
    return { host, moveState };
  }

  it('kills a banked draw at the switch edge', () => {
    const lbWid = widOf(WeaponType.Longbow);
    const { host, moveState } = drawnHost([lbWid, 2, 6, 7]);
    const armory = new PlayerLoadout(host);

    armory.selectSlot(1);

    expect(host.bowDrawWid).toBeNull();
    expect(moveState.bowDrawing).toBe(false);
  });

  it('clears even when the re-emit lands on the same charge wid', () => {
    const lbWid = widOf(WeaponType.Longbow);
    const { host, moveState } = drawnHost([lbWid, 2, 6, 7]);
    const armory = new PlayerLoadout(host);

    armory.emitWeaponSwitch(lbWid);

    expect(host.bowDrawWid).toBeNull();
    expect(moveState.bowDrawing).toBe(false);
  });
});

describe('parseLoadout migration', () => {
  it('truncates legacy 4-wide saves to the 3-slot kit', () => {
    // Pre-shrink saves are exactly-4-wid strings - the tail slot drops,
    // the first three picks survive the migration.
    expect(PlayerLoadout.parseLoadout('0,2,6,7')).toEqual([0, 2, 6]);
  });

  it('parses a native 3-wide save as-is', () => {
    expect(PlayerLoadout.parseLoadout('1,4,0')).toEqual([1, 4, 0]);
  });

  it('resets corrupt or short saves to the default kit', () => {
    expect(PlayerLoadout.parseLoadout('')).toEqual([0, 2, 6]);
    expect(PlayerLoadout.parseLoadout('0,2')).toEqual([0, 2, 6]);
    expect(PlayerLoadout.parseLoadout('x,y,z')).toEqual([0, 2, 6]);
  });
});
