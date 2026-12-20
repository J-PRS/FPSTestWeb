import { describe, it, expect, afterEach } from 'bun:test';
import { mkRoom, step, pin } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import { wallNow, wallMs, setWallNow } from '../../src/wallClock.ts';

// The birth lag-window chain, pinned by the 2026-12-05 prod autopsy:
// echo births were perfect (rewind origin exact) but srvAge read 0.00 -
// the fast-forward collapsed because uplinkMsOf zero-clamped the raw
// uplink BEFORE the clock-bias subtraction, so any client whose clock
// ran ahead (a third of prod claims: uplink.neg 101/307) spawned shells
// with no fast-forward at all - server arcs trailing the painted arc by
// the full transit, the 20-110m bind-splice class. These tests pin the
// composition order: raw uplink stays SIGNED until the bias comes out.

function lagOf(room: ReturnType<typeof mkRoom>): number {
  const {projs} = (room.projectiles as unknown as { projs: Map<string, { birthLagMs?: number }> });
  const rec = [...projs.values()].pop();
  return rec?.birthLagMs ?? 0;
}

function lastProj(room: ReturnType<typeof mkRoom>): { paintedOnly?: boolean } | undefined {
  const {projs} = (room.projectiles as unknown as { projs: Map<string, { paintedOnly?: boolean }> });
  return [...projs.values()].pop();
}

function fireAheadClock(room: ReturnType<typeof mkRoom>, id: string, aheadMs: number): void {
  // True uplink 40ms, client clock ahead by aheadMs: the stamp reads
  // (processing - 40) + ahead. At processing time that is fireAt =
  // wallNow() - 40 + ahead - raw uplink then reads 40 - ahead.
  room.messages.handleMessage(id, {
    type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 61.1, z: 0 },
    weaponType: WeaponType.BoltLauncher,
    fireAt: wallNow() - 40 + aheadMs,
  } as never);
}

afterEach(() => { setWallNow(); });

describe('scenario: lag window composition', () => {
  it('an ahead-clock client still fast-forwards once the bias converges', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    // Shadows only exist after move tracking - pong/uplink feeds no-op
    // without one (uplink.noshadow).
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    // Pong channel: RTT 80ms - the unforgeable reference transit is 40.
    room.moveSim.feedTransit('sh', 80);
    // Converge the bias instrument: clock 60ms ahead, true uplink 40 -
    // raw uplink reads -20, bias = raw - pongTransit = -60. Drive the
    // EMA directly; the composition under test is downstream of it.
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', -20);}
    fireAheadClock(room, 'sh', 60);
    step(room, 2);
    // Corrected window = raw(-20) - bias(~-60) = ~40ms - the TRUE
    // uplink. Pre-fix composition clamped raw to 0 first: birthLagMs 0.
    const lag = lagOf(room);
    expect(lag).toBeGreaterThan(25);
    expect(lag).toBeLessThan(60);
  });

  it('a post-convergence noise spike floors at the transit EMA instead of collapsing', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    room.moveSim.feedTransit('sh', 80);
    // Converge bias AND the physical transit EMA: corrected uplink 40ms.
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', -20);}
    // Clock jumps another 55ms ahead mid-stream (a client re-seat):
    // raw reads 40-115 = -75. The asymmetric bias filter snaps down on
    // the first post-jump sample - queue noise can't fake a low, so a
    // new low IS the clock - and the corrected window stays physical
    // (~40ms) instead of collapsing. Pre-convergence collapse is pinned
    // separately in the counters test below.
    fireAheadClock(room, 'sh', 115);
    step(room, 2);
    const lag = lagOf(room);
    // New floor law (prod-convicted 2026-12-20): the converged-bias floor
    // caps at 10ms of EMA-noise guard, not the transit scale - a hot-EMA
    // link force-aged truthful fast claims 3.4x under the old law, a
    // permanent speed-proportional shell displacement. The transient
    // post-jump claim pays one shot of under-aging; the asymmetric bias
    // snap re-converges the NEXT claim, so the error is bounded to one
    // shell instead of every shell. 10ms floor, not zero, not 40.
    expect(lag).toBeGreaterThan(5);
    expect(lag).toBeLessThan(20);
  });

  it('the collapse counters decompose by cause', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    // Shadows only exist after move tracking - pong/uplink feeds no-op
    // without one (uplink.noshadow).
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    // No pongs, no bias samples: the ahead-clock raw goes negative and
    // the window floors at zero - visible as lagRawNeg + lagBiasMissing
    // + lagZero, the exact triad prod was blind to.
    fireAheadClock(room, 'sh', 60);
    step(room, 2);
    expect(room.health.get('shot.lagRawNeg') ?? 0).toBeGreaterThan(0);
    expect(room.health.get('shot.lagBiasMissing') ?? 0).toBeGreaterThan(0);
    expect(room.health.get('shot.lagZero') ?? 0).toBeGreaterThan(0);
    expect(room.health.get('shot.lagN') ?? 0).toBeGreaterThan(0);
  });

  it('a synced clock yields a window near the true uplink', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    // Shadows only exist after move tracking - pong/uplink feeds no-op
    // without one (uplink.noshadow).
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    room.moveSim.feedTransit('sh', 80);
    // Synced clock: raw uplink = pong transit, bias converges to ~0.
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', 40);}
    fireAheadClock(room, 'sh', 0);
    step(room, 2);
    const lag = lagOf(room);
    expect(lag).toBeGreaterThan(25);
    expect(lag).toBeLessThan(60);
    expect(room.health.get('shot.lagZero') ?? 0).toBe(0);
  });

  it('a forged deep-past stamp stays bounded by the measured path', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    // Shadows only exist after move tracking - pong/uplink feeds no-op
    // without one (uplink.noshadow).
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    room.moveSim.feedTransit('sh', 80);
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', 40);}
    // Stamp 30s in the past - the ceiling caps the window at 1.5s (the
    // dodge-compression bound, postscript 28), never the stamp's depth.
    room.messages.handleMessage('sh', {
      type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 61.1, z: 0 },
      weaponType: WeaponType.BoltLauncher,
      fireAt: wallNow() - 30_000,
    } as never);
    step(room, 2);
    expect(lagOf(room)).toBeLessThanOrEqual(1500);
  });

  it('catastrophic birth debt withholds strict direct hits but exact paint still pays', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    room.players.addPlayer('vic');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    pin(room, 'vic', { x: 30, y: 61.1, z: 0 });
    room.players.getPlayer('sh')!.paintEvidence = true;
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    room.moveSim.feedTransit('sh', 80);
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', 40);}
    const hp0 = room.players.getPlayer('vic')!.health;
    room.messages.handleMessage('sh', {
      type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 61.1, z: 0 },
      weaponType: WeaponType.Chaingun, shotId: 'blackhole-shot',
      fireAt: wallNow() - 2500,
    } as never);
    step(room, 3);
    // The 1.5s ceiling sweep flies the shell past the victim inside the
    // birth fast-forward - the shell is already spent by the time step()
    // runs. That resolution IS the new-celing anatomy pinned: a deeply
    // aged shell must not pop into existence mid-arc for a full visible
    // flight - it resolves its sweep and is gone.
    expect(lastProj(room)).toBeUndefined();
    expect(room.players.getPlayer('vic')!.health).toBe(hp0);
    expect(room.health.get('shot.strictWithheld') ?? 0).toBeGreaterThan(0);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: 0, y: 61.1, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: 30, y: 61.1, z: 0, pt: wallNow() - 30, viewLagMs: 0, shot: 'blackhole-shot' },
    });
    expect(room.players.getPlayer('vic')!.health).toBeLessThan(hp0);
  });

  it('ordinary-debt direct shells are evidence-only for paint-capable clients, so unpainted strict arcs cannot pay', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    room.players.addPlayer('vic');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    pin(room, 'vic', { x: 30, y: 61.1, z: 0 });
    room.players.getPlayer('sh')!.paintEvidence = true;
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    room.moveSim.feedTransit('sh', 80);
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', 40);}
    const hp0 = room.players.getPlayer('vic')!.health;
    room.messages.handleMessage('sh', {
      type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 61.1, z: 0 },
      weaponType: WeaponType.Chaingun, shotId: 'ordinary-direct',
      fireAt: wallNow() - 100,
    } as never);
    step(room, 3);
    expect(lastProj(room)?.paintedOnly).toBe(true);
    expect(room.players.getPlayer('vic')!.health).toBe(hp0);
    expect(room.health.get('shot.strictWithheld') ?? 0).toBeGreaterThan(0);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: 0, y: 61.1, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: 30, y: 61.1, z: 0, pt: wallNow() - 30, viewLagMs: 0 },
    });
    expect(room.players.getPlayer('vic')!.health).toBe(hp0);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: 0, y: 61.1, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 2, aim: { wid: 7, x: 30, y: 61.1, z: 0, pt: wallNow() - 30, viewLagMs: 0, shot: 'ordinary-direct' },
    });
    expect(room.players.getPlayer('vic')!.health).toBeLessThan(hp0);
  });

  it('splash-capable victim contact is evidence-only too, while exact paint still pays the direct body', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    room.players.addPlayer('vic');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    pin(room, 'vic', { x: 30, y: 61.1, z: 0 });
    room.players.getPlayer('sh')!.paintEvidence = true;
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    room.moveSim.feedTransit('sh', 80);
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', 40);}
    const hp0 = room.players.getPlayer('vic')!.health;
    room.messages.handleMessage('sh', {
      type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 61.1, z: 0 },
      weaponType: WeaponType.BoltLauncher, shotId: 'ordinary-bolt',
      fireAt: wallNow() - 100,
    } as never);
    step(room, 3);
    expect(lastProj(room)?.paintedOnly).toBe(true);
    expect(room.players.getPlayer('vic')!.health).toBe(hp0);
    expect(room.health.get('shot.strictWithheld') ?? 0).toBeGreaterThan(0);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: 0, y: 61.1, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: 30, y: 61.1, z: 0, pt: wallNow() - 30, viewLagMs: 0, shot: 'ordinary-bolt' },
    });
    expect(room.players.getPlayer('vic')!.health).toBeLessThan(hp0);
  });

  it('blackhole exact evidence anchors the victim at the physical paint epoch, not the capped server shell age', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    room.players.addPlayer('vic');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    pin(room, 'vic', { x: 30, y: 61.1, z: 10 });
    room.players.getPlayer('sh')!.paintEvidence = true;
    room.wireIds.set('vic', 7);
    room.widToId.set(7, 'vic');
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    room.moveSim.feedTransit('sh', 80);
    // Clock 60ms ahead on an ordinary 40ms uplink reads -20ms; the pong
    // floor converges bias to -60. The later blackhole claim can then be
    // converted back to the physical fire wall time exactly.
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', -20);}
    const victim = room.players.getPlayer('vic')!;
    const now = wallNow();
    const fireWall = now - 2500;
    const paintWall = fireWall + 1200;
    const movedAt = fireWall + 1230;
    victim.position = { x: 30, y: 61.1, z: 10 };
    victim.velocity = { x: 0, y: 0, z: 0 };
    victim.history.length = 0;
    victim.history.push(
      { t: wallMs(fireWall), x: 30, y: 61.1, z: 0, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(paintWall - 10), x: 30, y: 61.1, z: 0, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(movedAt), x: 30, y: 61.1, z: 10, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(now), x: 30, y: 61.1, z: 10, vx: 0, vy: 0, vz: 0 },
    );
    const hp0 = victim.health;
    room.messages.handleMessage('sh', {
      type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 61.1, z: 0 },
      weaponType: WeaponType.Chaingun, shotId: 'blackhole-deep',
      fireAt: fireWall + 60,
    } as never);
    step(room, 3);
    expect(victim.health).toBe(hp0);
    room.messages.moves.handlePosition('sh', {
      type: 'position',
      position: { x: 0, y: 61.1, z: 0 }, rotation: { yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      seq: 1, aim: { wid: 7, x: 30, y: 61.1, z: 0, pt: paintWall + 60, viewLagMs: 0, shot: 'blackhole-deep' },
    });
    expect(victim.health).toBeLessThan(hp0);
    expect(room.health.get('shot.victimEpochExact') ?? 0).toBeGreaterThan(0);
  });
});
