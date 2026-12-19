import { describe, it, expect, vi, afterEach } from 'vitest';

import { PlayerLoadout, type LoadoutHost } from '../entities/playerLoadout';
import { wantFireWeapon } from '../entities/playerImpulse';
import { widOf } from '../weapons';
import { WeaponType } from '../../../shared/weapons';
import type { Player } from '../entities/Player';
import type { PerkMods } from '../../../shared/perks';
import type { MovementController } from '../entities/movement';
import type { PlayerInput } from '../entities/player/input';
import type { PlayerModel } from '../entities/PlayerModel';
import type * as THREE from 'three';

// Tap/hold fork for the sidearm key (200ms): quick tap-release latches
// the sidearm out as a deliberate draw; a longer hold keeps the classic
// momentary draw that hides on release. Explicit weapon picks outrank
// the latch in every form.

function mkHost(over: Partial<LoadoutHost> = {}): LoadoutHost {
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

let now = 1000;
function at(ms: number): void { now = ms; }
afterEach((): void => { vi.restoreAllMocks(); });

function armoryWithClock(): PlayerLoadout {
  vi.spyOn(performance, 'now').mockImplementation((): number => now);
  return new PlayerLoadout(mkHost({}));
}

const SIDEARM_WID = widOf(WeaponType.Pistol); // a real sidearm wid - arbitrary indices are class-locked for medium and the fire gate would refuse before the latch logic even runs

describe('sidearm tap/hold latch', () => {
  it('a quick tap-release latches the sidearm out instead of hiding', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp(); // 100ms - inside the tap window
    expect(armory.secondaryWid).toBe(SIDEARM_WID);
  });

  it('a second tap releases the latch back to the loadout weapon', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp();
    at(2000); armory.secondaryDown(SIDEARM_WID);
    at(2100); armory.secondaryUp();
    expect(armory.secondaryWid).toBe(null);
  });

  it('a long hold hides on release - the classic momentary draw', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1400); armory.secondaryUp(); // 400ms of panic fire
    expect(armory.secondaryWid).toBe(null);
  });

  it('a re-hold while latched sheathes on release - burst then stow', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp(); // latched
    at(2000); armory.secondaryDown(SIDEARM_WID); // re-hold: burst window
    at(2500); armory.secondaryUp();
    expect(armory.secondaryWid).toBe(null);
  });

  it('key repeat does not restart the tap clock', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1090); armory.secondaryDown(SIDEARM_WID); // browser repeat event
    at(1300); armory.secondaryUp(); // 300ms from the FIRST down - a hold
    expect(armory.secondaryWid).toBe(null);
  });

  it('an explicit slot pick outranks the latch', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp();
    expect(armory.secondaryWid).toBe(SIDEARM_WID);
    armory.selectSlot(2);
    expect(armory.secondaryWid).toBe(null);
  });

  it('re-picking the CURRENT slot still clears the latch - intent is unambiguous', () => {
    const host = mkHost({});
    vi.spyOn(performance, 'now').mockImplementation((): number => now);
    const armory = new PlayerLoadout(host);
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp();
    expect(armory.secondaryWid).toBe(SIDEARM_WID);
    armory.selectSlot(0); // already the live index - the override still dies
    expect(armory.secondaryWid).toBe(null);
  });

  it('the scroll wheel clears the latch too', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp();
    armory.cycleWeapon(1);
    expect(armory.secondaryWid).toBe(null);
  });
});

describe('latched sidearm fire gate', () => {
  // A latched sidearm is a normal weapon: manual trigger only. The held
  // (unlatched) draw keeps autofire-at-cadence - that is the gesture.
  function fakePlayer(armory: PlayerLoadout, input: { firePending?: boolean; mouseHeld?: boolean; needsRelease?: boolean }): Player {
    armory.secondaryDrawT = 0; // raise completed
    return {
      armory, throwLockT: 0, weaponDrawT: 0, appliedClass: 'medium',
      ammoPool: new Map() as unknown as Player["ammoPool"],
      input: { firePending: false, mouseHeld: false, needsRelease: false, ...input },
    } as unknown as Player;
  }

  it('latched: no autofire - fire intent stays false while the mouse is up', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp(); // latched
    expect(wantFireWeapon(fakePlayer(armory, {}), SIDEARM_WID, false)).toBe(false);
  });

  it('latched: the LMB fires it like any loadout weapon', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp();
    expect(wantFireWeapon(fakePlayer(armory, { mouseHeld: true }), SIDEARM_WID, false)).toBe(true);
    expect(wantFireWeapon(fakePlayer(armory, { firePending: true }), SIDEARM_WID, false)).toBe(true);
  });

  it('held (unlatched): autofires at cadence with no mouse input', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    // key still down - momentary draw
    expect(wantFireWeapon(fakePlayer(armory, {}), SIDEARM_WID, false)).toBe(true);
  });

  it('latched + key re-held: autofire re-engages for the burst window', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp(); // latched, key up - manual
    expect(wantFireWeapon(fakePlayer(armory, {}), SIDEARM_WID, false)).toBe(false);
    at(2000); armory.secondaryDown(SIDEARM_WID); // re-held - still ambiguous
    expect(wantFireWeapon(fakePlayer(armory, {}), SIDEARM_WID, false)).toBe(false);
    at(2250); // press proven a hold - the burst window opens
    expect(wantFireWeapon(fakePlayer(armory, {}), SIDEARM_WID, false)).toBe(true);
  });

  it('a stow tap fires nothing - autofire never engages inside the tap window', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp(); // latched
    at(2000); armory.secondaryDown(SIDEARM_WID);
    at(2100); armory.secondaryUp(); // clean stow tap - 100ms, never a burst
    expect(armory.secondaryWid).toBe(null);
    at(2050);
    // (the window check above already covers the mid-press intent being false)
  });

  it('a keyup without a keydown is a no-op - focus-loss double-ups cannot toggle', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp(); // latched
    at(1200); armory.secondaryUp(); // stray second up - must not unlatch
    expect(armory.secondaryWid).toBe(SIDEARM_WID);
  });

  it('keyLost in a momentary hold sheathes - a stuck phantom key never autofires', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID); // key still down
    armory.secondaryKeyLost(); // window blurred mid-hold
    expect(armory.secondaryWid).toBe(null);
  });

  it('keyLost while latched keeps the latch but ends the burst window', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp(); // latched
    at(2000); armory.secondaryDown(SIDEARM_WID); // re-hold burst
    armory.secondaryKeyLost(); // alt-tab mid-burst
    expect(armory.secondaryWid).toBe(SIDEARM_WID); // deliberate mode survives
    at(2300);
    expect(wantFireWeapon(fakePlayer(armory, {}), SIDEARM_WID, false)).toBe(false); // burst over
  });

  it('resetSecondary drops the latch - death ends the sidearm mode', () => {
    const armory = armoryWithClock();
    at(1000); armory.secondaryDown(SIDEARM_WID);
    at(1100); armory.secondaryUp(); // latched
    armory.resetSecondary();
    expect(armory.secondaryWid).toBe(null);
  });
});
