// The tipped-arrow oscillation bug: the belt input is level-triggered with
// hold-to-repeat - right for ordnance throws, fatal for the chamber toggle.
// Held a beat past the cadence, the press re-fires as an UNLOAD once per
// cadence tick; a loose landing in the unload phase pays a plain arrow
// (110, no blast) while the player swears the nade was on the tip. The
// chamber press edge-latches: one toggle per key-down, throws keep repeat.
import { describe, it, expect, vi } from 'vitest';
import { fireWeapons } from '../entities/playerImpulse.js';
import { widOf } from '../weapons';
import { WeaponType } from '../../../shared/weapons';
import type { Player } from '../entities/Player';

function mkPlayer(): Player {
  const longbowWid = widOf(WeaponType.Longbow);
  const p = {
    isDead: false,
    armory: { secondaryWid: null, secondaryLatched: false },
    appliedClass: 'medium',
    loadout: [longbowWid, 2, 6, 7],
    weaponIndex: 0,
    weaponDrawT: 0,
    fireTimer: 0,
    bowDrawWid: null,
    bowDrawAt: 0,
    bowCancelAt: -1,
    bowCancelFrom: 0,
    ammoPool: {},
    beltItem: 'impact',
    beltCharges: 4,
    beltTimer: -1,
    throwLockT: -1,
    shootAnimTimer: 0,
    loadedShell: undefined,
    input: {
      mouseHeld: false, firePending: false, reloadPending: false,
      beltHeld: false, beltLatch: false, needsRelease: false,
    },
    movement: { getState: (): { bowDrawing: boolean } => ({ bowDrawing: false }) },
    model: { weaponThrow: vi.fn() },
    onBelt: vi.fn(),
    onWeaponFire: null,
    onReload: null,
    setLoadoutSlot: vi.fn(),
    pos: { clone: (): object => ({ x: 0, y: 0, z: 0 }) },
    vel: { clone: (): object => ({ x: 0, y: 0, z: 0 }) },
    getAimDir: (): object => ({ x: 0, y: 0, z: 1 }),
  };
  return p as unknown as Player;
}

function frame(p: Player): void {
  // Force both gates open each frame - the worst-case hold: without the
  // latch every frame is a fresh press, the exact oscillation shape.
  p.beltTimer = -1;
  p.throwLockT = -1;
  fireWeapons(p);
}

describe('chamber toggle edge latch', () => {
  it('holding the belt key fires exactly one chamber press', () => {
    const p = mkPlayer();
    p.input.beltHeld = true;
    for (let i = 0; i < 20; i += 1) {frame(p);}
    expect(p.onBelt).toHaveBeenCalledTimes(1);
    expect(p.input.beltLatch).toBe(true);
  });

  it('a fresh press after key-up toggles again (the deliberate unload)', () => {
    const p = mkPlayer();
    p.input.beltHeld = true;
    frame(p);
    expect(p.onBelt).toHaveBeenCalledTimes(1);
    p.input.beltHeld = false;
    frame(p); // key-up frame clears the latch
    expect(p.input.beltLatch).toBe(false);
    p.input.beltHeld = true;
    frame(p);
    expect(p.onBelt).toHaveBeenCalledTimes(2);
  });

  it('plain throws keep hold-to-repeat (no latch armed)', () => {
    const p = mkPlayer();
    (p as unknown as { beltItem: string }).beltItem = 'grenade'; // not loadable into the longbow
    p.input.beltHeld = true;
    for (let i = 0; i < 5; i += 1) {frame(p);}
    expect((p.onBelt as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1);
    expect(p.input.beltLatch).toBe(false);
  });
});
