import { describe, it, expect, vi } from 'vitest';
import {
  kbEchoHorizon, kbStampDeadline, kbMissFields, projWireAt,
  expectDamageEcho, confirmDamageEcho, hasPendingEcho,
  noteVictimDeath, noteVictimRespawn,
  noteShellFate, parityLines, parityProbes, hitvisRing, sweepDamageEchoes, voidPendingEchoes, voidDamageEchoShot,
  noteConeDivergence, noteBlastEvent, nearestBlastEvent, noteVictimHitProx, bindVictimProbe, victimhitBlastExcess,
} from '../game/parity.js';
import { WEAPONS } from '../../../shared/weapons.js';
import { ghostClaims, noteGhostClaim } from '../game/ghostClaim.js';
import { RemoteInterp, type InterpHost } from '../entities/remoteInterp.js';
import * as THREE from 'three';

// Pins for the lag-comp parity machinery proven in the wtsoak runs:
// verdict horizons, victim-death voiding, shot-aware consume, and the
// transit-corrected ghost epoch. Regression in any of these reproduces
// as silent dmg-echo/kb-echo misses in soak - the complaint classes.

const vid = (): string => `v${Math.random().toString(36).slice(2)}`;

describe('kbEchoHorizon', (): void => {
  it('floors at 1600 and grows with RTT, never below echo round-trip', (): void => {
    expect(kbEchoHorizon(0, 0)).toBe(1600);
    expect(kbEchoHorizon(50, 0)).toBe(1600);
    expect(kbEchoHorizon(350, 0)).toBe(1600); // volatile-lane flush ~1s post-destroy
    expect(kbEchoHorizon(700, 0)).toBe(1700);
  });
  it('stretches through wire silence but caps the stretch', (): void => {
    expect(kbEchoHorizon(0, 500)).toBe(2000); // +400 of stall
    expect(kbEchoHorizon(0, 10_000)).toBe(3600); // stall stretch capped at +2000
    expect(kbEchoHorizon(0, 50)).toBe(1600); // <100ms stall ignored
  });
});

describe('kbStampDeadline', (): void => {
  const H = 1000;
  it('a stamp with no pid expires at the plain horizon', (): void => {
    expect(kbStampDeadline({ t: 100 }, H)).toBe(1100);
  });
  it('a pid-bound stamp waits for its shell TTL + transit', (): void => {
    // Disc (wt 1) flies until contact - its destroy legitimately lands
    // ~10s out; a 4s deadline would miss the echo and raw-apply a double.
    const t = 5000;
    const d = kbStampDeadline({ t, pid: 'sp-1', wt: 1 }, H);
    const ttl = (WEAPONS[1]!.maxLifetime ?? 2) * 1000;
    expect(d).toBe(t + H + Math.min(ttl, 9000) + 1500);
    // Weapon TTL longer than the cap still caps at 9s.
    const d2 = kbStampDeadline({ t, pid: 'sp-2', wt: 4 }, H);
    expect(d2 - (t + H + 1500)).toBeLessThanOrEqual(9000);
  });
  it('a wire-destroyed stamp expires one horizon past the destroy', (): void => {
    expect(kbStampDeadline({ t: 100, pid: 'sp-1', wt: 1, wireT: 9000 }, H)).toBe(10_000);
  });
});

describe('kbMissFields', (): void => {
  it('keeps the painted center after the match center is wire-recentered', (): void => {
    const now = performance.now();
    const row = kbMissFields({ x: 10, y: 0, z: 0, ox: 3, oy: 0, oz: 0, t: now - 1000, pid: 'sp-x', wt: 4, wireAt: { x: 10, y: 0, z: 0 }, wireT: now - 100 }, now);
    expect(row.offM).toBe(0);
    expect(row.pd).toBe(7);
    expect(row.px).toBe('3,0,0');
  });

  it('says whether the shell fate exists when the stamp never bound it', (): void => {
    const now = performance.now();
    projWireAt.set('sp-missing-bind', { at: { x: 1, y: 2, z: 3 }, t: now - 250 });
    const row = kbMissFields({ x: 0, y: 0, z: 0, t: now - 1000, pid: 'sp-missing-bind' }, now);
    expect(row.wf).toBe(1);
    expect(row.wfAgeMs).toBeGreaterThanOrEqual(250);
    projWireAt.delete('sp-missing-bind');
  });
});

describe('damage echo ledger', (): void => {
  it('mirrors detailed hitvis events to a preload hook for production probes', (): void => {
    const events: { kind?: string }[] = [];
    const g = window as unknown as { __hitvisEvent?: (event: { kind: string }) => void };
    g.__hitvisEvent = (event): void => { events.push(event); };
    try {
      expectDamageEcho(vid(), 20, { wt: 1, shotId: 'hook1' });
      expect(events.at(-1)?.kind).toBe('stamp');
    } finally {
      delete g.__hitvisEvent;
    }
  });

  it('merges same victim+wt+shotId stamps, splits different ones', (): void => {
    const v = vid();
    const before = parityProbes.echoesStamped;
    expectDamageEcho(v, 25, { wt: 1, shotId: 'sh1' });
    expectDamageEcho(v, 25, { wt: 1, shotId: 'sh1' }); // same -> merge
    expectDamageEcho(v, 25, { wt: 1, shotId: 'sh2' }); // new shot -> split
    expectDamageEcho(v, 25, { wt: 3 });        // new wt -> split
    expect(parityProbes.echoesStamped - before).toBe(4);
    confirmDamageEcho(v, 'sh1');
    confirmDamageEcho(v, 'sh2');
    confirmDamageEcho(v);
    expect(hasPendingEcho(v)).toBe(false);
  });

  it('an authoritative exact-hit confirm retires exact paint evidence', (): void => {
    voidPendingEchoes();
    ghostClaims.length = 0;
    const v = vid();
    noteGhostClaim(v, 1, 2, 3, true, 'exact-retire');
    expect(ghostClaims.some((c): boolean => c.id === v && c.shot === 'exact-retire')).toBe(true);
    confirmDamageEcho(v, 'exact-retire');
    expect(ghostClaims.some((c): boolean => c.id === v && c.shot === 'exact-retire')).toBe(false);
    ghostClaims.length = 0;
    voidPendingEchoes();
  });

  it('shot-aware confirm prefers the matching stamp among same-victim echoes', (): void => {
    const v = vid();
    expectDamageEcho(v, 10, { wt: 1, shotId: 'AAA' });
    expectDamageEcho(v, 40, { wt: 1, shotId: 'BBB' });
    const before = parityProbes.echoesConfirmed;
    confirmDamageEcho(v, 'BBB');
    expect(parityProbes.echoesConfirmed - before).toBe(1);
    // AAA remains pending - a stray confirm can't eat the wrong stamp.
    expect(hasPendingEcho(v)).toBe(true);
    confirmDamageEcho(v);
    expect(hasPendingEcho(v)).toBe(false);
  });

  it('a confirm tagged to a different shot cannot swallow a shotId-bound whiff', (): void => {
    const v = vid();
    // Painted hit stamped under shot A whiffs; the wire then credits a
    // hit from shot B. Before the strict fallback, B's confirm retired
    // A's pending echo and the whiff never reached the dump.
    expectDamageEcho(v, 25, { wt: 1, shotId: 'shotA' });
    const confirmedBefore = parityProbes.echoesConfirmed;
    confirmDamageEcho(v, 'shotB');
    expect(parityProbes.echoesConfirmed - confirmedBefore).toBe(0);
    expect(hasPendingEcho(v)).toBe(true); // expires as a miss instead
    // B's confirm may still settle an unlabeled stamp on the victim.
    expectDamageEcho(v, 10, { wt: 1 });
    confirmDamageEcho(v, 'shotB');
    sweepDamageEchoes(performance.now() + 15_000, 0);
    expect(hasPendingEcho(v)).toBe(false);
  });

  it('a shotId-bound echo cannot expire before the shell TTL horizon', (): void => {
    const v = vid();
    expectDamageEcho(v, 50, { wt: 1, shotId: 'ttl1' });
    const now = performance.now();
    // wt:1 maxLifetime=12s -> deadline = stamp + 900 + min(12000,9000):
    // sweeping at +5s must NOT expire it (the fate legitimately lands later).
    sweepDamageEchoes(now + 5000, 0);
    expect(hasPendingEcho(v)).toBe(true);
    // Past the horizon it expires.
    sweepDamageEchoes(now + 11_000, 0);
    expect(hasPendingEcho(v)).toBe(false);
  });

  it('a victim who died around the stamp voids the verdict', (): void => {
    const v = vid();
    const voidsBefore = parityProbes.echoesVoided ?? 0;
    expectDamageEcho(v, 30, { wt: 1, shotId: 'dead1' });
    noteVictimDeath(v); // server skips dead targets - echo can never confirm
    sweepDamageEchoes(performance.now() + 15_000, 0);
    expect(parityProbes.echoesVoided).toBe(voidsBefore + 1);
    expect(hasPendingEcho(v)).toBe(false);
  });

  it('a respawned victim is judgeable again', (): void => {
    const v = vid();
    noteVictimDeath(v);
    noteVictimRespawn(v);
    expectDamageEcho(v, 30, { wt: 1, shotId: 'revive1' });
    const voidsBefore = parityProbes.echoesVoided ?? 0;
    sweepDamageEchoes(performance.now() + 15_000, 0);
    expect(parityProbes.echoesVoided).toBe(voidsBefore); // missed, not voided
    expect(hasPendingEcho(v)).toBe(false);
  });

  it('a non-server-simmed weapon echo expires silently', (): void => {
    const v = vid();
    expectDamageEcho(v, 25, { wt: 29 }); // wt:29 has no WEAPONS row -> never simmed
    sweepDamageEchoes(performance.now() + 15_000, 0);
    expect(hasPendingEcho(v)).toBe(false);
  });

  it('fates arriving after an expired shot count as fate-late, not a fresh verdict', (): void => {
    const v = vid();
    expectDamageEcho(v, 30, { wt: 1, shotId: 'late1' });
    sweepDamageEchoes(performance.now() + 15_000, 0);
    noteShellFate('late1', { x: 1, y: 2, z: 3 }); // lands in expiredShots
    expect(parityProbes.fatesSeen).toBeGreaterThan(0);
  });

  it('a fan pull reports the fate nearest the predicted contact, not the last destroy', (): void => {
    const v = vid();
    const shot = `fan-${vid()}`;
    expectDamageEcho(v, 9, { wt: 6, shotId: shot, at: { x: 0, y: 0, z: 0 } });
    noteShellFate(shot, { x: 100, y: 0, z: 0 }); // sibling pellet, far away
    noteShellFate(shot, { x: 2, y: 0, z: 0 });   // the pellet that mattered
    sweepDamageEchoes(performance.now() + 15_000, 0);
    const dump = parityLines().join('\n');
    expect(dump).toContain(`"shot":"${shot}"`);
    expect(dump).toContain('"srvAt":"2,0,0"');
    expect(dump).toContain('"fates":2');
  });

});

describe('damage echo preconfirm ordering', (): void => {
  it('a shot verdict voids every pending stamp for that shell instead of manufacturing phantom victimless debt', (): void => {
    const v = vid();
    const voidsBefore = parityProbes.echoesVoided ?? 0;
    expectDamageEcho(v, 14, { wt: 23, shotId: 'reject-shot' });
    expect(voidDamageEchoShot('reject-shot', 'reject')).toBe(1);
    expect(hasPendingEcho(v)).toBe(false);
    expect(parityProbes.echoesVoided ?? 0).toBe(voidsBefore + 1);
    expect(hitvisRing.at(-1)).toMatchObject({ kind: 'void-reject', victim: v, shotId: 'reject-shot' });
  });

  it('a top-up edge without a pending stamp is a payment continuation, not phantom damage', (): void => {
    voidPendingEchoes();
    const v = vid();
    const phantomBefore = parityProbes.hitvisPhantom ?? 0;
    const noPaintBefore = parityProbes.hitvisNoPaint ?? 0;
    const topupBefore = parityProbes.hitvisTopup ?? 0;
    confirmDamageEcho(v, 'topup-orphan', 'topup');
    expect(parityProbes.hitvisTopup ?? 0).toBe(topupBefore + 1);
    expect(parityProbes.hitvisPhantom ?? 0).toBe(phantomBefore);
    expect(parityProbes.hitvisNoPaint ?? 0).toBe(noPaintBefore);
  });

  it('a top-up edge still consumes its exact pending stamp when the splash edge was lost', (): void => {
    const v = vid();
    expectDamageEcho(v, 18, { wt: 23, shotId: 'topup-exact' });
    confirmDamageEcho(v, 'topup-exact', 'topup');
    expect(hasPendingEcho(v)).toBe(false);
  });

  it('a wire confirm landing BEFORE the stamp satisfies it (ordering inversion)', (): void => {
    const v = vid();
    const confirmedBefore = parityProbes.echoesConfirmed;
    const noPaintBefore = parityProbes.hitvisNoPaint ?? 0;
    const ordBefore = parityProbes.hitvisOrd ?? 0;
    // Server shell outran the replica: the playerHit arrives while no
    // echo is pending, then the painted contact stamps a beat later.
    confirmDamageEcho(v, 'pre1');
    expectDamageEcho(v, 13, { wt: 46, shotId: 'pre1' });
    expect(parityProbes.echoesConfirmed - confirmedBefore).toBe(1);
    expect(parityProbes.hitvisOrd ?? 0).toBe(ordBefore + 1);
    expect(parityProbes.hitvisNoPaint ?? 0).toBe(noPaintBefore);
    expect(hasPendingEcho(v)).toBe(false);
    sweepDamageEchoes(performance.now() + 15_000, 0); // nothing left to expire
  });

  it('a Longbow pre-confirm uses shell lifetime instead of the flat ordering grace', (): void => {
    voidPendingEchoes();
    const v = vid(), phantomBefore = parityProbes.hitvisPhantom ?? 0, baseNow = performance.now();
    confirmDamageEcho(v, 'bow-pre', 'body', 50);
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => baseNow + 3100);
    try {
      parityLines();
      expect(parityProbes.hitvisPhantom ?? 0).toBe(phantomBefore);
      spy.mockImplementation(() => baseNow + 9100);
      parityLines();
      expect(parityProbes.hitvisPhantom ?? 0).toBe(phantomBefore + 1);
    } finally { spy.mockRestore(); }
    voidPendingEchoes();
  });

  it('the dump itself expires an unmatched pre-confirm instead of hiding a phantom forever', (): void => {
    voidPendingEchoes(); // isolate exact phantom delta from prior ledger tests
    const v = vid(), phantomBefore = parityProbes.hitvisPhantom ?? 0, noPaintBefore = parityProbes.hitvisNoPaint ?? 0;
    confirmDamageEcho(v, 'orphan-dump');
    const baseNow = performance.now();
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => baseNow + 3100);
    try {
      parityLines();
    } finally {
      spy.mockRestore();
    }
    expect(parityProbes.hitvisPhantom ?? 0).toBe(phantomBefore + 1);
    expect(parityProbes.hitvisNoPaint ?? 0).toBe(noPaintBefore + 1);
    expect(hitvisRing.at(-1)?.kind.startsWith('noPaint')).toBe(true);
    expect(hitvisRing.at(-1)?.shotId).toBe('orphan-dump');
    voidPendingEchoes();
  });

  it('noPaint expiry carries the victim replication state at the unpainted confirm', (): void => {
    voidPendingEchoes();
    const v = vid();
    bindVictimProbe(() => ({ atCap: true, viewLagMs: 720, rgGap: 18.5 }));
    confirmDamageEcho(v, 'orphan-starved', 'body');
    const baseNow = performance.now();
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => baseNow + 3100);
    try {
      parityLines();
    } finally {
      spy.mockRestore();
      bindVictimProbe(() => null);
    }
    expect(hitvisRing.at(-1)).toMatchObject({ kind: expect.stringMatching(/^noPaint/), victim: v, shotId: 'orphan-starved', lane: 'body', cap: 1, lag: 720, rg: 18.5 });
    voidPendingEchoes();
  });

  it('a stale pre-confirm cannot satisfy a fresh-session stamp', (): void => {
    const v = vid();
    confirmDamageEcho(v, 'stale1');
    voidPendingEchoes(); // reclaim - the pre-confirm died with the old socket
    expectDamageEcho(v, 13, { wt: 46, shotId: 'stale1' });
    expect(hasPendingEcho(v)).toBe(true); // stamp stands, expiry decides
    sweepDamageEchoes(performance.now() + 15_000, 0); // leave nothing pending
  });

  it('a session reset voids pending echoes instead of reporting dead-wire misses', (): void => {
    const v = vid();
    const voidsBefore = parityProbes.echoesVoided ?? 0;
    expectDamageEcho(v, 25, { wt: 1, shotId: 'reconnect1' });
    voidPendingEchoes(); // reclaim: the confirming playerHit died with the old socket
    expect(parityProbes.echoesVoided).toBe(voidsBefore + 1);
    expect(hasPendingEcho(v)).toBe(false);
    sweepDamageEchoes(performance.now() + 15_000, 0); // nothing left to expire
  });

  it('a delayed server hit still settles an echo that expired during congestion', (): void => {
    const unpaidNow = (): number => Number((parityLines().find((l): boolean => l.includes('hitvis:')) ?? '').match(/unpaid=(\d+)/)?.[1] ?? -1);
    voidPendingEchoes();
    const v = vid();
    const unpaid0 = unpaidNow();
    const late0 = parityProbes.hitvisLateConfirm ?? 0;
    expectDamageEcho(v, 8, { wt: 3, shotId: 'late-confirm-a' });
    sweepDamageEchoes(performance.now() + 4000, 0); // Chaingun horizon is 2.4s without wire stall
    expect(unpaidNow()).toBe(unpaid0 + 1);
    confirmDamageEcho(v, 'late-confirm-a');
    expect(unpaidNow()).toBe(unpaid0);
    expect(parityProbes.hitvisLateConfirm ?? 0).toBe(late0 + 1);
    expect(parityLines().some((l): boolean => l.includes('hitvis-late: late='))).toBe(true);
  });
});

// ---- The adjudicated ghost epoch ----
// The server rewinds a victim to shooterTransit + shooterViewLag -
// victimTransit; sampling the raw view ghost misses by (victimPing -
// shooterPing)/2. ghostPosition's arithmetic lives on RemotePlayer, but
// its inputs (viewEpochT, wirePingMs, sampleGhostAt) are all here.

const mkHost = (): InterpHost => ({
  position: new THREE.Vector3(),
  previousPosition: new THREE.Vector3(),
  rotation: { yaw: 0, pitch: 0, roll: 0 },
  velocity: new THREE.Vector3(),
  serverVelocity: new THREE.Vector3(),
  terrain: null, playerId: 'victim', armorClass: 'scout',
});

describe('transit-corrected ghost epoch', (): void => {
  it('wirePingMs carries the remote ping', (): void => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      const ri = new RemoteInterp(mkHost());
      ri.onUpdate({ x: 0, y: 20, z: 0 }, { yaw: 0, pitch: 0 }, 160, { x: 0, y: 0, z: 0 }, 50);
      expect(ri.wirePingMs).toBe(160);
      vi.setSystemTime(1_000_050);
      ri.onUpdate({ x: 1, y: 20, z: 0 }, { yaw: 0, pitch: 0 }, 220, { x: 0, y: 0, z: 0 }, 100);
      expect(ri.wirePingMs).toBe(220);
    } finally { vi.useRealTimers(); }
  });

  it('the corrected epoch samples buffer truth the raw view epoch misses', (): void => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      const ri = new RemoteInterp(mkHost());
      const SPD = 30; // 30 m/s mover
      let srvT = 0;
      for (let i = 0; i < 12; i += 1) {
        srvT += 50;
        ri.onUpdate({ x: srvT * 0.03, y: 20, z: 0 }, { yaw: 0, pitch: 0 }, 160, { x: SPD, y: 0, z: 0 }, srvT);
        vi.setSystemTime(1_000_000 + i * 16);
        ri.step(0.016, false);
      }
      // The correction: server judges at viewEpoch + (victimPing - shooterPing)/2.
      // Victim ping 160, shooter transit ~1ms -> +79ms of rewind shift; at
      // 30 m/s that is ~2.4m the raw view ghost would read stale.
      const viewEpoch = ri.viewEpochT;
      const shooterTransit = 1;
      const corrected = viewEpoch + ri.wirePingMs / 2 - shooterTransit;
      const gRaw = new THREE.Vector3();
      const gAdj = new THREE.Vector3();
      expect(ri.sampleGhostAt(viewEpoch, gRaw)).toBe(true);
      expect(ri.sampleGhostAt(corrected, gAdj)).toBe(true);
      const shift = gAdj.x - gRaw.x;
      // 79ms x 30m/s = 2.37m - the two epochs must differ by ~the victim's
      // transit share or the correction is a no-op (the soak's rim class).
      expect(shift).toBeGreaterThan(1.5);
      expect(shift).toBeLessThan(4);
    } finally { vi.useRealTimers(); }
  });
});

describe('cone-divergence voids', (): void => {
  it('echoes of echo-proven cone-divergent shots expire voided, not unpaid', (): void => {
    const v = vid();
    // Bloom cone weapon (wt25 Sprinkler is server-simmed, so it is judgeable
    // without the void) stamped, then the echo bind proves divergence.
    expectDamageEcho(v, 20, { wt: 25, shotId: 'coneA' });
    noteConeDivergence('coneA');
    const voidedBefore = parityProbes.echoesVoided ?? 0;
    sweepDamageEchoes(performance.now() + 15_000, 0);
    expect(hasPendingEcho(v)).toBe(false);
    expect((parityProbes.echoesVoided ?? 0) - voidedBefore).toBeGreaterThanOrEqual(1);
  });

  it('non-divergent shots of the same weapon still expire judgeable', (): void => {
    const v = vid();
    expectDamageEcho(v, 20, { wt: 25, shotId: 'coneB' });
    // no divergence noted - the echo must NOT void through the cone path
    const voidedBefore = parityProbes.echoesVoided ?? 0;
    sweepDamageEchoes(performance.now() + 15_000, 0);
    // judgeable expiry counts a dmg-echo miss, not a void
    expect(parityProbes.echoesVoided ?? 0).toBe(voidedBefore);
  });
});

describe('displacement voids', (): void => {
  // wt1 disc: no splash. Victim at 10 m/s -> band = 10*0.35+2 = 5.5m.
  it('beyond-band displacement with stale wire voids as starvation noise', (): void => {
    const v = vid();
    expectDamageEcho(v, 30, { wt: 1, shotId: 'dspA',
      at: { x: 0, y: 0, z: 0 }, vWire: { x: 20, y: 0, z: 0 }, vSpd: 10, vWireAgeMs: 1200 });
    const voidedBefore = parityProbes.echoesVoided ?? 0;
    sweepDamageEchoes(performance.now() + 15_000, 0);
    expect((parityProbes.echoesVoided ?? 0) - voidedBefore).toBeGreaterThanOrEqual(1);
  });

  it('beyond-band displacement with FRESH wire still counts judgeable', (): void => {
    const v = vid();
    expectDamageEcho(v, 30, { wt: 1, shotId: 'dspB',
      at: { x: 0, y: 0, z: 0 }, vWire: { x: 20, y: 0, z: 0 }, vSpd: 10, vWireAgeMs: 120 });
    const voidedBefore = parityProbes.echoesVoided ?? 0;
    sweepDamageEchoes(performance.now() + 15_000, 0);
    expect(parityProbes.echoesVoided ?? 0).toBe(voidedBefore);
  });

  it('inside-band displacement voids regardless of wire age', (): void => {
    const v = vid();
    // aimOff 3m inside the 5.5m band, fresh wire - interp noise, voided.
    expectDamageEcho(v, 30, { wt: 1, shotId: 'dspC',
      at: { x: 0, y: 0, z: 0 }, vWire: { x: 3, y: 0, z: 0 }, vSpd: 10, vWireAgeMs: 100 });
    const voidedBefore = parityProbes.echoesVoided ?? 0;
    sweepDamageEchoes(performance.now() + 15_000, 0);
    expect((parityProbes.echoesVoided ?? 0) - voidedBefore).toBeGreaterThanOrEqual(1);
  });
});

describe('victimhit census truthfulness', (): void => {
  it('reports shell and blast error as excess over splash radius plus rewind gap', (): void => {
    // Disc splash radius is 10m: a 14m victim-to-blast reading is a 4m
    // WYSIWYG break, not a 14m one. Raw averages made ordinary rim hits
    // look like catastrophic projectile divergence.
    noteVictimHitProx({ d: 14, shooter: 'shooter-x', wt: 1, bd: 14, gd: 0, src: 'exact', q: false });
    const line = parityLines().find((l): boolean => l.includes('victimhit:')) ?? '';
    expect(line).toContain('wts=w1:Disc:1');
    expect(line).toContain('exact: n=1 avg=14.00m');
    expect(line).toContain('sxAvg=4.00m');
    expect(line).toContain('blast: n=1 avg=14.00m');
    expect(line).toContain('bxAvg=4.00m');
  });

  it('uses the authoritative blast radius when the hit edge carries it', (): void => {
    expect(victimhitBlastExcess({ d: 14, shooter: 'shooter-x', wt: 1, bd: 14, br: 14, gd: 0, src: 'exact', q: false } as never)).toBe(0);
  });
});

describe('blast event attribution', (): void => {
  it('nearestBlastEvent finds fresh events inside the window only', (): void => {
    noteBlastEvent({ x: 10, y: 0, z: 0 });
    expect(nearestBlastEvent(12, 0, 0)).toBeCloseTo(2, 1);
    expect(nearestBlastEvent(100, 0, 0)).toBeCloseTo(90, 1);
  });
  it('a zero-age window excludes everything already stamped', (): void => {
    noteBlastEvent({ x: 0, y: 0, z: 0 });
    // maxAgeMs 0: even microseconds of elapsed time exceed it - the
    // window semantics themselves are what the victimhit attribution
    // relies on to forget a mine blast.
    expect(nearestBlastEvent(0, 0, 0, 0)).toBe(Infinity);
  });
});
