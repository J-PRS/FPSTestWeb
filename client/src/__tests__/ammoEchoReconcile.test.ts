import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ServerMessage } from '../../../shared/protocol.js';
import { WeaponType } from '../../../shared/weapons.js';
import { makeDeps, feed } from './netHarness.js';

vi.mock('../core/sfx.js', () => ({ at: (): void => { return; }, shotAt: (): void => { return; }, init: (): void => { return; }, hitMarker: (): void => { return; }, playerHurt: (): void => { return; }, shieldHit: (): void => { return; }, killConfirm: (): void => { return; }, flagCue: (): void => { return; }, matchHorn: (): void => { return; } }));
vi.mock('../entities/PlayerModel.js', (): { PlayerModel: () => { load: () => Promise<void> } } => ({
  PlayerModel: function (): { load: () => Promise<void> } {
    return new Proxy({ load: (): Promise<void> => Promise.resolve() }, {
      get: (t, k): unknown => (k in t ? (t as Record<PropertyKey, unknown>)[k] : (): void => { return; }),
    });
  },
}));
globalThis.fetch = ((): Promise<Response> => new Promise<Response>((): void => { return; })) as unknown as typeof fetch;

// Regression: under loss the server echo can predate fire claims that are
// still waiting on resend/verdict. Adopting it raw erased those local
// debits; when the resend landed the server became one round drier per
// lost pull, ending in the repeating PlasmaGun ammo-dry loop.
describe('pool ammo echo reconciliation', (): void => {
  let h!: ReturnType<typeof makeDeps>;
  beforeEach((): void => {
    h = makeDeps();
    (h.player as unknown as { ammoPool: Map<number, unknown> }).ammoPool = new Map();
  });

  const echo = (): void => {
    feed(h.nm, { type: 'yourAmmo', ammo: [[WeaponType.PlasmaGun, 10]] } as ServerMessage);
  };
  const banked = (): number => (h.player as unknown as { ammoPool: Map<number, { ammo: number }> }).ammoPool.get(WeaponType.PlasmaGun)!.ammo;
  const pendingShot = (shotId: string, fireAt?: number): void => {
    (h.nm as unknown as { claimIntents: unknown[] }).claimIntents.push({
      msg: { type: 'shotFired', weaponType: WeaponType.PlasmaGun, shotId, fireAt }, t: performance.now(),
    });
  };

  it('ages the echo by wire transit instead of inventing regen at arrival', (): void => {
    (h.nm as unknown as { serverNowMs(): number }).serverNowMs = (): number => 100_000;
    feed(h.nm, { type: 'yourAmmo', ammo: [[WeaponType.PlasmaGun, 10]], at: 99_500 } as ServerMessage);
    const cell = (h.player as unknown as { ammoPool: Map<number, { t: number }> }).ammoPool.get(WeaponType.PlasmaGun)!;
    expect(cell.t).toBeCloseTo(performance.now() / 1000 - 0.5, 2);
  });

  it('holds unresolved predicted debits out of the server count', (): void => {
    echo();
    expect(banked()).toBe(10);
    pendingShot('a');
    pendingShot('b');
    echo();
    expect(banked()).toBe(8);
    (h.nm as unknown as { noteShotEcho(s: string): void }).noteShotEcho('a');
    echo();
    expect(banked()).toBe(9);
    (h.nm as unknown as { noteShotEcho(s: string): void }).noteShotEcho('b');
    echo();
    expect(banked()).toBe(10);
  });

  it('exact echo shot ids are the representation oracle across clock-ordering races', (): void => {
    (h.nm as unknown as { serverNowMs(): number }).serverNowMs = (): number => 100_000;
    const exactEcho = (): void => {
      feed(h.nm, { type: 'yourAmmo', ammo: [[WeaponType.PlasmaGun, 10]], at: 99_500, shots: { [WeaponType.PlasmaGun]: ['represented'] } } as ServerMessage);
    };
    exactEcho();
    expect(banked()).toBe(10);
    pendingShot('represented', 99_400);
    (h.nm as unknown as { noteShotEcho(s: string): void }).noteShotEcho('represented');
    pendingShot('racing', 99_490); // clock-estimate order says pre-echo; exact oracle says otherwise
    (h.nm as unknown as { noteShotEcho(s: string): void }).noteShotEcho('racing');
    exactEcho();
    expect(banked()).toBe(9); // racing stays held even though its spawn verdict already landed
    pendingShot('dry', 99_480);
    exactEcho();
    expect(banked()).toBe(8);
    feed(h.nm, { type: 'shotRejected', reason: 'Shot: ammo dry', weaponType: WeaponType.PlasmaGun, shotId: 'dry', ammoSpent: false } as ServerMessage);
    exactEcho();
    expect(banked()).toBe(9); // a pre-cost verdict releases its predicted debit exactly
  });

  it('stamps causal shot sequence per weapon before journaling the claim', (): void => {
    const sent: { shotSeq?: number; weaponType?: number; shotId?: string }[] = [];
    (h.nm as unknown as { connected: boolean }).connected = true;
    (h.nm as unknown as { send(m: unknown): void }).send = (m: unknown): void => { sent.push(m as { shotSeq?: number; weaponType?: number; shotId?: string }); };
    const fire = (weaponType: number, shotId: string): void => {
      (h.nm as unknown as { sendShotFired(a: { weaponType: number; shotId: string }): void }).sendShotFired({ weaponType, shotId });
    };
    fire(WeaponType.PlasmaGun, 'p1');
    fire(WeaponType.PlasmaGun, 'p2');
    fire(WeaponType.Disc, 'd1');
    expect(sent.map((m) => [m.weaponType, m.shotSeq])).toEqual([
      [WeaponType.PlasmaGun, 1], [WeaponType.PlasmaGun, 2], [WeaponType.Disc, 1],
    ]);
  });

  it('keeps post-echo stamped pulls held even after their verdicts arrive first', (): void => {
    (h.nm as unknown as { serverNowMs(): number }).serverNowMs = (): number => 100_000;
    const staleEcho = (): void => {
      feed(h.nm, { type: 'yourAmmo', ammo: [[WeaponType.PlasmaGun, 10]], at: 99_500 } as ServerMessage);
    };
    staleEcho();
    expect(banked()).toBe(10);
    pendingShot('a', 99_600);
    pendingShot('b', 99_700);
    staleEcho();
    expect(banked()).toBe(8);
    (h.nm as unknown as { noteShotEcho(s: string): void }).noteShotEcho('a');
    staleEcho();
    expect(banked()).toBe(8);
    (h.nm as unknown as { noteShotEcho(s: string): void }).noteShotEcho('b');
    staleEcho();
    expect(banked()).toBe(8);
  });
});
