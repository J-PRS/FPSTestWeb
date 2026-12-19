import { describe, expect, it, vi } from 'vitest';
import { fireWeapons, bowChargeProbe } from '../entities/playerImpulse.js';
import { widOf } from '../weapons.js';
import { WeaponType } from '../../../shared/weapons.js';
import type { Player } from '../entities/Player.js';

/** The re-bank latch: a hold that banked a draw must never re-bank on
 *  its own - the next draw needs a full release and a fresh press
 *  (the input layer clears needsRelease on the physical press edge). */

function bowPlayer(): Player {
  const wid = widOf(WeaponType.Longbow);
  return {
    isDead: false,
    throwLockT: 0,
    weaponDrawT: 0,
    armory: { secondaryWid: null, secondaryDrawT: 0 },
    appliedClass: 'medium',
    input: { mouseHeld: false, firePending: false, needsRelease: false, reloadPending: false, beltHeld: false },
    fireTimer: 0,
    shootAnimTimer: 0,
    loadout: [wid],
    weaponIndex: 0,
    ammoPool: new Map(),
    beltItem: 'mine',
    beltTimer: 1,
    beltCharges: 0,
    loadedShell: undefined,
    bowDrawWid: null,
    bowDrawAt: 0,
    bowCancelAt: -1,
    bowCancelFrom: 0,
    movement: { getState: (): Record<string, unknown> => ({}) },
    pos: { clone: (): unknown => ({}) },
    vel: { clone: (): unknown => ({}) },
    getAimDir: (): unknown => ({}),
    setLoadoutSlot: (): void => undefined,
  } as unknown as Player;
}

describe('longbow re-bank latch', () => {
  it('a continuous hold banks once, then never re-banks across the loose', () => {
    const p = bowPlayer();
    p.input.mouseHeld = true; // press
    fireWeapons(p);
    expect(p.bowDrawWid).not.toBeNull(); // banked
    expect(p.input.needsRelease).toBe(true); // latched at the bank
    p.input.mouseHeld = false; // release - the loose
    fireWeapons(p);
    expect(p.bowDrawWid).toBeNull();
    // Cadence elapsed (fireTimer is wall-clocked down in the real tick -
    // zeroed here) so ONLY the latch can explain a missing bank. Button
    // held again but the press edge never re-clears the latch (the same
    // physical hold continuing): no bank.
    p.fireTimer = 0;
    p.input.mouseHeld = true;
    fireWeapons(p);
    expect(p.bowDrawWid).toBeNull();
  });

  it('a fresh press (input layer clears the latch) banks the next draw', () => {
    const p = bowPlayer();
    p.input.mouseHeld = true;
    fireWeapons(p);
    p.input.mouseHeld = false;
    fireWeapons(p); // loosed
    // Cadence elapsed, then the physical re-press: input.ts keydown/
    // mousedown clears needsRelease, and the bank starts.
    p.fireTimer = 0;
    p.input.mouseHeld = true;
    p.input.needsRelease = false;
    fireWeapons(p);
    expect(p.bowDrawWid).not.toBeNull();
  });

  it('the loose carries the client-measured draw duration', () => {
    const p = bowPlayer();
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      let evt: { drawMs?: number } | undefined;
      p.onWeaponFire = (_def, e): void => { evt = e; };
      p.input.mouseHeld = true;
      fireWeapons(p);
      vi.advanceTimersByTime(300);
      p.input.mouseHeld = false;
      fireWeapons(p);
      expect(evt?.drawMs).toBeCloseTo(300, 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reload-cancel reverses the draw instead of vanishing the arrow', () => {
    const p = bowPlayer();
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      p.input.mouseHeld = true;
      fireWeapons(p);
      expect(p.bowDrawWid).not.toBeNull();
      // hold the draw for a beat so there is real charge to reverse
      vi.advanceTimersByTime(400);
      fireWeapons(p);
      const before = bowChargeProbe(p);
      expect(before).toBeGreaterThan(0);
      // R pressed: the cancel stamps the reverse, and the probe must
      // keep returning a positive-but-decaying fraction (string forward,
      // arrow still nocked) instead of snapping to -1.
      p.input.reloadPending = true;
      fireWeapons(p);
      expect(p.bowDrawWid).toBeNull();
      const justAfter = bowChargeProbe(p);
      expect(justAfter).toBeGreaterThan(0);
      expect(justAfter).toBeLessThanOrEqual(before + 1e-9);
      vi.advanceTimersByTime(100);
      const later = bowChargeProbe(p);
      expect(later).toBeGreaterThan(0);
      expect(later).toBeLessThan(justAfter);
      // the reverse fully relaxes in well under a second
      vi.advanceTimersByTime(1000);
      expect(bowChargeProbe(p)).toBe(-1);
    } finally {
      vi.useRealTimers();
    }
  });
});