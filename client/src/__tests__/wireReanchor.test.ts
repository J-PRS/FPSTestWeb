/* oxlint-disable typescript/no-explicit-any -- test stubs are deliberately loosely typed */
/** Wire-level binding seam coverage: a predicted own shell in the registry
 *  + a projectileCreated echo through the REAL dispatch path must reanchor
 *  the shell onto the server arc - with the velocity aged through the
 *  projection, not copied stale (the along-track divergence regression). */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as THREE from 'three';
import { makeDeps, feed } from './netHarness.js';
import { Projectile } from '../projectiles/Projectile';
import { BOLT_CONFIG } from '../projectiles/index';
import type { ProjectileConfig } from '../projectiles/types';
import type { ServerMessage } from '../../../shared/protocol.js';

vi.mock('../game/sfx.js', () => ({ sfx: new Proxy({}, { get: (): () => void => (): void => { return; } }) }));
vi.mock('../player/PlayerModel.js', () => ({ PlayerModel: class { readonly stub = true; } }));

const G = -20;
const flatTerrain = { getHeight: (): number => -1000 } as never;

function ownShell(h: ReturnType<typeof makeDeps>, shotId: string, age: number): Projectile {
  const cfg = Object.assign({}, BOLT_CONFIG, { gravity: true }) as ProjectileConfig;
  const p = new Projectile(new THREE.Scene(), new THREE.Vector3(0, 60, 0), new THREE.Vector3(1, 0.3, 0).normalize(), new THREE.Vector3(), cfg);
  p.vel.set(55, 25, 0); // exact test velocity, not constructor composition
  p.shotId = shotId;
  p.age = age;
  h.world.projectileRegistry.byShotId.set(shotId, p);
  return p;
}

function echoMsg(shotId: string, pos: { x: number; y: number; z: number }, vel: { x: number; y: number; z: number }, srvAge: number): ServerMessage {
  return {
    type: 'projectileCreated', projectileId: 'sp-42', ownerId: 'tester-local',
    position: pos, velocity: vel, weaponType: 0, shotId, age: srvAge,
  } as unknown as ServerMessage;
}

describe('own-shell echo binding (wire level)', (): void => {
  let h!: ReturnType<typeof makeDeps>;
  beforeEach((): void => { h = makeDeps(); });

  it('binds the server id and reanchors onto the echo arc with aged velocity', (): void => {
    const shell = ownShell(h, 's-1', 0.5);
    // Server echo: state valid at srvAge 0.3, mid-arc of the same flight.
    const echoVel = { x: 55, y: 25 + G * 0.3, z: 0 }; // honest server vy at age 0.3
    const echoPos = { x: 55 * 0.3, y: 60 + 25 * 0.3 + 0.5 * G * 0.09, z: 0 };
    feed(h.nm, echoMsg('s-1', echoPos, echoVel, 0.3));
    expect(shell.serverProjectileId).toBe('sp-42');
    expect(shell.boundAtAge).toBeCloseTo(0.5, 5);
    // Reanchor projects the echo state forward from srvAge to the shell's
    // age (0.2s): position ballistic, velocity aged - the regression pin.
    const delta = 0.2;
    expect(shell.pos.x).toBeCloseTo(echoPos.x + echoVel.x * delta, 4);
    expect(shell.pos.y).toBeCloseTo(echoPos.y + echoVel.y * delta + 0.5 * G * delta * delta, 4);
    expect(shell.vel.y).toBeCloseTo(echoVel.y + G * delta, 4);
    expect(shell.vel.x).toBeCloseTo(echoVel.x, 6);
  });

  it('a reanchored shell continues on the server arc (no downrange overshoot)', (): void => {
    const shell = ownShell(h, 's-2', 0.5);
    const echoVel = { x: 55, y: 25 + G * 0.3, z: 0 };
    const echoPos = { x: 55 * 0.3, y: 60 + 25 * 0.3 + 0.5 * G * 0.09, z: 0 };
    feed(h.nm, echoMsg('s-2', echoPos, echoVel, 0.3));
    // Step forward 0.4s on the cell grid and compare against the Euler
    // arc continued from the reanchor state - never the meters of the
    // stale-vy overshoot this regression pinned.
    const dt = 0.05;
    shell.update(dt, flatTerrain); // spawn frame consumed
    let ey = shell.pos.y; let evy = shell.vel.y;
    let ex = shell.pos.x; const ez = shell.pos.z;
    const flat = flatTerrain;
    for (let i = 0; i < 8; i += 1) {
      evy += G * dt; ex += shell.vel.x * dt; ey += evy * dt;
      shell.update(dt, flat);
    }
    void ez;
    const err = Math.hypot(shell.pos.x - ex, shell.pos.y - ey);
    expect(err).toBeLessThan(0.02);
  });

  it('an echo for a dead/unknown shell is benign (no throw, no spawn)', (): void => {
    feed(h.nm, echoMsg('s-nonexistent', { x: 0, y: 60, z: 0 }, { x: 1, y: 0, z: 0 }, 0));
    expect(h.world.projectileRegistry.byId.has('sp-42')).toBe(false);
  });
});

describe('remote replica seeding (wire level)', (): void => {
  let h!: ReturnType<typeof makeDeps>;
  beforeEach((): void => { h = makeDeps(); });

  it('a remote shell seeds ballistically aged through the latency lead', (): void => {
    // Bot shell echo: state valid at age 0.2. The replica advances only
    // the echo's own transit - with gravity now applied to both pos and
    // vel (the linear-advance regression class).
    feed(h.nm, {
      type: 'projectileCreated', projectileId: 'sp-77', ownerId: 'BOT-X',
      position: { x: 10, y: 60, z: 0 }, velocity: { x: 40, y: 12, z: 0 },
      weaponType: 4, age: 0.2,
    } as unknown as ServerMessage);
    const replica = h.world.projectiles.find((p): boolean => p.serverProjectileId === 'sp-77' || p.isRemote);
    expect(replica).toBeDefined();
    expect(replica!.isRemote).toBe(true);
    // Seeded age is at least the stamped wire age (plus the echo transit
    // lead the clock estimate grants) and vy is never ABOVE the honest
    // ballistic value for whatever delta was applied.
    expect(replica!.age).toBeGreaterThanOrEqual(0.2);
    const advanced = replica!.age - 0.2;
    // vy must equal echo vy + g x (seed advance) within a frame of slack -
    // the pre-fix bug left vy verbatim at the echo value.
    expect(replica!.vel.y).toBeCloseTo(12 + G * advanced, 1);
  });

  it('a gravity-free remote shell seeds linearly (unchanged behavior)', (): void => {
    feed(h.nm, {
      type: 'projectileCreated', projectileId: 'sp-78', ownerId: 'BOT-X',
      position: { x: 10, y: 60, z: 0 }, velocity: { x: 100, y: 5, z: 0 },
      weaponType: 3, age: 0.2,
    } as unknown as ServerMessage);
    const replica = h.world.projectiles.find((p): boolean => p.isRemote);
    expect(replica).toBeDefined();
    const advanced = replica!.age - 0.2;
    // Gravity shells age vy by g x advance; gravity-free stay verbatim.
    const wantVy = replica!.config.gravity ? 5 + G * advanced : 5;
    expect(replica!.vel.y).toBeCloseTo(wantVy, 1);
  });
});

/** The whole pipeline, measured the way the live dumps measure it:
 *  fire → echo → reanchor → fly → destroy echo → the trajDiv the probe
 *  records must be centimeters, never the 2-7m along-track class. */
describe('full pipeline divergence (wire level)', (): void => {
  it('an honest echo chain measures ~zero trajectory divergence', async (): Promise<void> => {
    const h = makeDeps();
    const cfg = Object.assign({}, BOLT_CONFIG, { gravity: true }) as ProjectileConfig;
    const org = new THREE.Vector3(0, 100, 0);
    const V = { x: 55, y: 25, z: 0 };
    const shell = new Projectile(new THREE.Scene(), org.clone(), new THREE.Vector3(1, 0.4, 0).normalize(), new THREE.Vector3(), cfg);
    shell.vel.set(V.x, V.y, V.z);
    shell.launchVel.set(V.x, V.y, V.z);
    shell.shotOrigin.copy(org);
    shell.shotId = 's-pipe';
    h.world.projectileRegistry.byShotId.set('s-pipe', shell);
    // Server fast-forwards the birth by the lag window: echo state at sa0.
    const sa0 = 0.25;
    const echoPos = { x: org.x + V.x * sa0, y: org.y + V.y * sa0 + 0.5 * G * sa0 * sa0, z: 0 };
    const echoVel = { x: V.x, y: V.y + G * sa0, z: 0 };
    // Fly the prediction to the same epoch the echo will land at: 20 cells.
    const dt = 0.05;
    shell.update(dt, flatTerrain); // spawn frame consumed
    for (let i = 0; i < 9; i += 1) {shell.update(dt, flatTerrain);} // 9 cells = age 0.45
    expect(shell.age).toBeCloseTo(0.45, 5);
    feed(h.nm, {
      type: 'projectileCreated', projectileId: 'sp-pipe', ownerId: 'tester-local',
      position: echoPos, velocity: echoVel, weaponType: 0, shotId: 's-pipe', age: sa0,
    } as unknown as ServerMessage);
    // Fly both arcs forward together: 8 more cells to age 0.85.
    for (let i = 0; i < 8; i += 1) {shell.update(dt, flatTerrain);}
    expect(shell.age).toBeCloseTo(0.85, 4);
    // The server shell dies at exactly this age - death position on the
    // honest analytic arc (cell-aligned ages make Euler drift vanish).
    const sa1 = shell.age;
    const deathPos = { x: org.x + V.x * sa1, y: org.y + V.y * sa1 + 0.5 * G * sa1 * sa1, z: 0 };
    const { trajDivStats } = await import('../game/parity.js');
    const before = trajDivStats().n;
    feed(h.nm, {
      type: 'projectileDestroyed', projectileId: 'sp-pipe', shotId: 's-pipe',
      position: deathPos, age: sa1,
    } as unknown as ServerMessage);
    expect(trajDivStats().n).toBe(before + 1);
    const { trajRecent } = await import('../game/parity.js');
    const last = trajRecent()[trajRecent().length - 1]!;
    // The pipeline verdict: analytic-vs-Euler drift only, centimeters.
    expect(last.d).toBeLessThan(0.5);
    expect(last.al ?? 99).toBeLessThan(0.5);
  });
});

/** Wire-driven bounce keyframes: the reseat snaps to the authority's
 *  post-bounce state and replays forward through gravity-aware advanceBy
 *  - the linear-replay regression class lives here for GL/bombard. */
describe('bounce keyframe replay (wire level)', (): void => {
  it('a keyframed wire-driven replica replays ballistically from the keyframe epoch', async (): Promise<void> => {
    const h = makeDeps();
    // GL shell (weaponType 5, bounces=true - wire-driven pilot weapon).
    feed(h.nm, {
      type: 'projectileCreated', projectileId: 'sp-77', ownerId: 'BOT-X',
      position: { x: 0, y: 60, z: 0 }, velocity: { x: 30, y: 20, z: 0 },
      weaponType: 5, age: 0.1,
    } as unknown as ServerMessage);
    const replica = h.world.projectiles.find((p): boolean => p.isRemote);
    expect(replica).toBeDefined();
    expect(replica!.wireDriven).toBe(true);
    // Bounce keyframe: post-bounce state valid at age 0.5. The reseat
    // snaps to it and replays the elapsed delta with gravity.
    // Keyframes ride the binary lane only - no JSON form exists.
    const { encodeProjBounce } = await import('../../../shared/wire.js');
    const { feedBin } = await import('./netHarness.js');
    feedBin(h.nm, encodeProjBounce({
      projId: 77, position: { x: 12, y: 40, z: 0 }, velocity: { x: 25, y: 15, z: 0 },
      age: 0.5, t: 0,
    }));
    // Snapped exactly: pos/vel are the keyframe state projected by the
    // wire-clock delta (zero here - unsynced test clock snaps without replay).
    expect(replica!.pos.x).toBeCloseTo(12, 4);
    expect(replica!.pos.y).toBeCloseTo(40, 4);
    expect(replica!.vel.x).toBeCloseTo(25, 4);
    expect(replica!.age).toBeCloseTo(0.5, 4);
  });

  it('exact and out-of-order duplicate keyframes never re-enter the reseat path', async (): Promise<void> => {
    const h = makeDeps();
    feed(h.nm, {
      type: 'projectileCreated', projectileId: 'sp-89', ownerId: 'BOT-X',
      position: { x: 0, y: 60, z: 0 }, velocity: { x: 30, y: 20, z: 0 },
      weaponType: 5, age: 0.1,
    } as unknown as ServerMessage);
    const { encodeProjBounce } = await import('../../../shared/wire.js');
    const { feedBin } = await import('./netHarness.js');
    const { parityProbes } = await import('../game/parity.js');
    const frame = (age: number): Uint8Array => encodeProjBounce({
      projId: 89, position: { x: 12, y: 40, z: 0 }, velocity: { x: 25, y: 15, z: 0 }, age, t: 0,
    });
    const before = parityProbes.keyframesSeen ?? 0;
    feedBin(h.nm, frame(0.5));
    expect(parityProbes.keyframesSeen).toBe(before + 1);
    feedBin(h.nm, frame(0.5));
    feedBin(h.nm, frame(0.4));
    expect(parityProbes.keyframesSeen).toBe(before + 1);
    feedBin(h.nm, frame(0.6));
    expect(parityProbes.keyframesSeen).toBe(before + 2);
  });

  it('a room epoch purge drops the replica map entry, so a reused id cannot reseat the old corpse', async (): Promise<void> => {
    const h = makeDeps();
    feed(h.nm, {
      type: 'projectileCreated', projectileId: 'sp-91', ownerId: 'BOT-X',
      position: { x: 0, y: 60, z: 0 }, velocity: { x: 30, y: 20, z: 0 },
      weaponType: 5, age: 0.1,
    } as unknown as ServerMessage);
    const replica = h.world.projectiles.find((p): boolean => p.isRemote)!;
    const before = replica.pos.clone();
    const { PROTOCOL_VERSION } = await import('../../../shared/protocol.js');
    feed(h.nm, { type: 'gameState', players: [], protocolVersion: PROTOCOL_VERSION, room: 'next-room' } as ServerMessage);
    const { encodeProjBounce } = await import('../../../shared/wire.js');
    const { feedBin } = await import('./netHarness.js');
    feedBin(h.nm, encodeProjBounce({
      projId: 91, position: { x: 999, y: 999, z: 999 }, velocity: { x: 1, y: 0, z: 0 }, age: 0.6, t: 0,
    }));
    expect(replica.pos.distanceTo(before)).toBeLessThan(0.001);
  });

  it('unseated rebase backlog keyframes never mutate pre-rebase replicas', async (): Promise<void> => {
    const h = makeDeps();
    const { markRebaseUnseated, markTruthSeated } = await import('../game/net/resync.js');
    try {
      feed(h.nm, {
        type: 'projectileCreated', projectileId: 'sp-92', ownerId: 'BOT-X',
        position: { x: 0, y: 60, z: 0 }, velocity: { x: 30, y: 20, z: 0 },
        weaponType: 5, age: 0.1,
      } as unknown as ServerMessage);
      const replica = h.world.projectiles.find((p): boolean => p.isRemote)!;
      const before = replica.pos.clone();
      markRebaseUnseated();
      const { encodeProjBounce } = await import('../../../shared/wire.js');
      const { feedBin } = await import('./netHarness.js');
      feedBin(h.nm, encodeProjBounce({
        projId: 92, position: { x: 999, y: 999, z: 999 }, velocity: { x: 1, y: 0, z: 0 }, age: 0.6, t: 0,
      }));
      expect(replica.pos.distanceTo(before)).toBeLessThan(0.001);
    } finally {
      markTruthSeated();
    }
  });
});

/** echoExactAge noise-band adoption: the wire-clock age (srvAge + elapsed
 *  since srvT) is adopted only when it disagrees with the local age past
 *  0.3s - inside the band the local clock is kept so jitter doesn't pop. */
describe('echoExactAge noise band (wire level)', (): void => {
  function syncClock(h: ReturnType<typeof makeDeps>): void {
    const now = Date.now();
    h.nm.pingReceived(now, 0, now);
  }

  function timedEcho(shotId: string, srvAge: number, t: number): ServerMessage {
    const echoVel = { x: 55, y: 25 + G * srvAge, z: 0 };
    const echoPos = { x: 55 * srvAge, y: 60 + 25 * srvAge + 0.5 * G * srvAge * srvAge, z: 0 };
    return {
      type: 'projectileCreated', projectileId: 'sp-43', ownerId: 'tester-local',
      position: echoPos, velocity: echoVel, weaponType: 0, shotId, age: srvAge, t,
    } as unknown as ServerMessage;
  }

  it('adopts the wire-clock age when it disagrees past the 0.3s band', (): void => {
    const h = makeDeps();
    syncClock(h);
    const shell = ownShell(h, 's-10', 1);
    const serverNow = (h.nm as unknown as { serverNowMs(): number | undefined }).serverNowMs();
    expect(serverNow).toBeDefined();
    // echoAge = 0.4 + 0.25 = 0.65 vs lp.age 1.0 -> 0.35 apart: adoption.
    feed(h.nm, timedEcho('s-10', 0.4, serverNow! - 250));
    expect(shell.age).toBeCloseTo(0.65, 1);
  });

  it('adopts the wire-clock age even inside sub-0.3 disagreement', (): void => {
    const h = makeDeps();
    syncClock(h);
    const shell = ownShell(h, 's-11', 1);
    const serverNow = (h.nm as unknown as { serverNowMs(): number | undefined }).serverNowMs();
    // echoAge = 0.9 + 0.25 = 1.15 vs lp.age 1.0 -> 0.15 apart. The old
    // noise band kept the local clock here; that band was the along-track
    // divergence factory (systematic 30-80ms lag-window skew hid inside
    // it), so the wire clock is now law at ANY disagreement.
    feed(h.nm, timedEcho('s-11', 0.9, serverNow! - 250));
    expect(shell.age).toBeCloseTo(1.15, 1);
  });

  it('falls back to the half-ping estimate with an unsynced clock', (): void => {
    const h = makeDeps();
    // No sync: serverNowMs undefined -> ping-fallback age math still runs.
    const shell = ownShell(h, 's-12', 1);
    feed(h.nm, timedEcho('s-12', 0.9, 12_345));
    // Fallback target = lp.age - ping/2000; harness ping is 0 or unset,
    // so the shell keeps ~its local age - never NaN/undefined.
    expect(Number.isFinite(shell.age)).toBe(true);
    expect(shell.serverProjectileId).toBe('sp-43');
  });
});

/** Synced-clock keyframes replay forward through gravity-aware advanceBy:
 *  the snap lands at the keyframe epoch, then the wire-clock elapsed is
 *  ballistically projected - the linear-replay regression lived exactly
 *  here for wire-driven shells. */
describe('synced keyframe replay (wire level)', (): void => {
  it('replays the elapsed wire-clock delta ballistically', async (): Promise<void> => {
    const h = makeDeps();
    const now = Date.now();
    h.nm.pingReceived(now, 0, now);
    feed(h.nm, {
      type: 'projectileCreated', projectileId: 'sp-88', ownerId: 'BOT-X',
      position: { x: 0, y: 60, z: 0 }, velocity: { x: 30, y: 20, z: 0 },
      weaponType: 5, age: 0.1,
    } as unknown as ServerMessage);
    const replica = h.world.projectiles.find((p): boolean => p.isRemote);
    expect(replica).toBeDefined();
    const serverNow = (h.nm as unknown as { serverNowMs(): number | undefined }).serverNowMs();
    expect(serverNow).toBeDefined();
    const { encodeProjBounce } = await import('../../../shared/wire.js');
    const { feedBin } = await import('./netHarness.js');
    // Keyframe state valid at age 0.5, stamped 0.1s ago: fresh enough for
    // a bounce shell, the replica must replay that delta with gravity.
    feedBin(h.nm, encodeProjBounce({
      projId: 88, position: { x: 12, y: 40, z: 0 }, velocity: { x: 25, y: 15, z: 0 },
      age: 0.5, t: serverNow! - 100,
    }));
    // Measure the replay interval the wire clock actually applied instead
    // of assuming 100ms wallclock - full-suite load jitters that handoff by
    // milliseconds. The ballistic assertion remains exact: linear replay
    // misses the gravity term in both position and velocity.
    const replay = replica!.age - 0.5;
    expect(replay).toBeGreaterThan(0.05);
    expect(replay).toBeLessThan(0.15);
    expect(replica!.pos.x).toBeCloseTo(12 + 25 * replay, 4);
    expect(replica!.pos.y).toBeCloseTo(40 + 15 * replay + 0.5 * G * replay * replay, 4);
    expect(replica!.vel.y).toBeCloseTo(15 + G * replay, 4);
  });
});
