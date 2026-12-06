import { describe, it, expect, afterEach } from 'bun:test';
import { mkRoom, step, pin } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import { wallNow, setWallNow } from '../../src/wallClock.ts';

// Regression: the render-stall artifact (2026-12-06). The client's echo
// turnaround rides its render event loop, so a busy renderer inflates
// pong RTT samples. Pre-fix the bias reference was the pong EMA: the
// converged bias went negative by ~half the stall, and corrected =
// raw - bias then inflated EVERY lag window by that artifact - uniform
// over-aging, explosions blooming meters ahead of painted shells
// (localhost log: bias -51.6 turned raw 66.7 into a 118ms window).
// The min-filtered reference (10s window floor) is stall-immune because
// minimums occur on unstalled loops. These tests pin: stall in the pong
// channel must not move the converged bias, and lag windows on a clean
// clock must stay near true transit instead of inflating.

function lagOf(room: ReturnType<typeof mkRoom>): number {
  const projs = (room.projectiles as unknown as { projs: Map<string, { birthLagMs?: number }> }).projs;
  const rec = [...projs.values()].pop();
  return rec?.birthLagMs ?? 0;
}

afterEach(() => { setWallNow(); });

describe('scenario: render-stall poison in the bias channel', () => {
  it('stalled pong samples do not drag the converged bias negative', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    // True clock offset zero, true uplink 10ms. Pong RTT = 20 + stall
    // with stall uniform-ish 0..120ms (busy renderer): EMA would read
    // ~40ms of transit where the floor reads ~10. Feeding deterministic
    // pseudo-stalls; the floor only needs one clean sample in 10s.
    for (let i = 0; i < 40; i += 1) {
      const stall = (i * 37) % 120;
      room.moveSim.feedTransit('sh', 20 + stall);
    }
    // Uplink claims: honest 10ms + tiny queue noise, never stalled
    // asymmetrically - claims and pongs share the wire, not the render loop.
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', 10 + (i % 3));}
    const bias = room.moveSim.uplinkBiasOf('sh') ?? 999;
    // Pre-fix: bias converged toward 10 - ~40 = -30ms or worse.
    // Post-fix: min reference ~10ms -> bias ~0-3ms.
    expect(bias).toBeGreaterThan(-12);
    expect(bias).toBeLessThan(12);
  });

  it('lag windows do not inflate by the stall artifact on a clean clock', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    for (let i = 0; i < 40; i += 1) {
      const stall = (i * 53) % 100;
      room.moveSim.feedTransit('sh', 20 + stall);
    }
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', 10);}
    // True uplink 10ms, clock exact: fireAt stamps wallNow() - 10.
    room.messages.handleMessage('sh', {
      type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 61.1, z: 0 },
      weaponType: WeaponType.BoltLauncher,
      fireAt: wallNow() - 10,
    } as never);
    step(room, 2);
    const lag = lagOf(room);
    // Honest window ~10ms + floor effects. Pre-fix artifact: bias ~-30
    // to -50 inflated this to 40-70ms. Post-fix it must stay tight.
    expect(lag).toBeLessThan(35);
  });

  it('a genuinely offset clock still converges through the floor reference', () => {
    const room = mkRoom({ bots: 0 }, 'dm');
    room.players.addPlayer('sh');
    pin(room, 'sh', { x: 0, y: 61.1, z: 0 });
    room.moveSim.track('sh', { x: 0, y: 61.1, z: 0 }, 0, {});
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedTransit('sh', 80);}
    // Clock 60ms ahead, true uplink 40: raw uplink reads 40 - 60 = -20.
    for (let i = 0; i < 40; i += 1) {room.moveSim.feedUplink('sh', -20);}
    const bias = room.moveSim.uplinkBiasOf('sh') ?? 999;
    // bias must converge near -60 (the true offset), not collapse to 0:
    // the min-filtered reference changes WHAT queue noise contributes,
    // not the honest clock signal.
    expect(bias).toBeLessThan(-40);
    expect(bias).toBeGreaterThan(-80);
  });
});
