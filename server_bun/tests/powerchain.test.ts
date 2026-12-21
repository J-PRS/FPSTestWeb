import { describe, it, expect } from 'bun:test';
import { Room } from '../src/Room.ts';
import { resolveMapSpec } from '../../shared/mapSpec.ts';
import { simMs } from '../src/simClock.ts';

// End-to-end power-grid proof: a team's base assets live on its generator.
// Kill the generator -> sentry stops firing, sensor stops pinging, and the
// respawn (or repair) brings the whole grid back. Observables are the real
// wire broadcasts (sentryShot / sensorPing / deployDown / deployUp), not
// internal state peeks.

function poweredSpec() {
  const base = resolveMapSpec(null);
  return Object.assign({}, base, {
    deploys: [
      { kind: 'generator', pos: { x: 0, y: 5, z: 0 }, team: 'alpha' as const },
      { kind: 'baseturret', pos: { x: 10, y: 5, z: 0 }, team: 'alpha' as const },
      { kind: 'sensor', pos: { x: -10, y: 5, z: 0 }, team: 'alpha' as const },
    ],
  });
}

function wireLog(room: Room): { type: string }[] {
  const log: { type: string }[] = [];
  const orig = room.broadcast.bind(room);
  room.broadcast = (msg: { type: string }) => { log.push({ type: msg.type }); orig(msg); };
  return log;
}

function countSince(log: { type: string }[], type: string, from: number): number {
  return log.slice(from).filter((m) => m.type === type).length;
}

describe('power chain', () => {
  it('generator death darkens turret + sensor, respawn relights them', () => {
    const room = new Room('t', null, '', poweredSpec());
    const log = wireLog(room);

    // Hostile in the open, in range of both sentry and sensor.
    const foe = room.players.addPlayer('foe', undefined);
    foe.position = { x: 30, y: 5, z: 0 };
    foe.team = 'bravo';
    foe.hasReceivedPosition = true;
    foe.protectedUntil = simMs(0);

    // Phase 1: powered grid - sentry fires, sensor pings.
    for (let i = 0; i < 120; i++) {room.deployables.tick(0.05);} // 6s
    const shotsPowered = countSince(log, 'sentryShot', 0);
    const pingsPowered = countSince(log, 'sensorPing', 0);
    expect(shotsPowered).toBeGreaterThan(0);
    expect(pingsPowered).toBeGreaterThan(0);

    // Kill the generator with overwhelming blast damage.
    room.deployables.applyBlast({ x: 0, y: 5, z: 0 }, 99999, 6, 'foe');
    expect(countSince(log, 'deployDown', 0)).toBeGreaterThan(0);
    const gen = room.deployables.snapshot().find((d) => d.kind === 'generator');
    expect(gen!.hp).toBeLessThanOrEqual(0);

    // Phase 2: dark grid - no new shots, no new pings.
    const mark = log.length;
    for (let i = 0; i < 120; i++) {room.deployables.tick(0.05);} // 6s dark
    expect(countSince(log, 'sentryShot', mark)).toBe(0);
    expect(countSince(log, 'sensorPing', mark)).toBe(0);

    // Phase 3: respawn timer (120s) expires - grid relights. The sentry
    // shot the foe dead during phase 1 (proof in itself) - stand him
    // back up so the relit grid has a target again.
    for (let i = 0; i < 2500; i++) {room.deployables.tick(0.05);} // 125s
    expect(countSince(log, 'deployUp', mark)).toBeGreaterThan(0);
    foe.isDead = false;
    foe.health = foe.maxHealth;
    const mark2 = log.length;
    for (let i = 0; i < 120; i++) {room.deployables.tick(0.05);}
    expect(countSince(log, 'sentryShot', mark2)).toBeGreaterThan(0);
    expect(countSince(log, 'sensorPing', mark2)).toBeGreaterThan(0);
  });

  it('teams without a generator are always powered', () => {
    const spec = Object.assign({}, resolveMapSpec(null), {
      deploys: [{ kind: 'baseturret', pos: { x: 10, y: 5, z: 0 }, team: 'alpha' as const }],
    });
    const room = new Room('t', null, '', spec);
    const log = wireLog(room);
    const foe = room.players.addPlayer('foe', undefined);
    foe.position = { x: 30, y: 5, z: 0 };
    foe.team = 'bravo';
    foe.hasReceivedPosition = true;
    foe.protectedUntil = simMs(0);
    for (let i = 0; i < 120; i++) {room.deployables.tick(0.05);}
    expect(countSince(log, 'sentryShot', 0)).toBeGreaterThan(0);
  });
});
