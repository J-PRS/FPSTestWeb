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

vi.mock('../game/sfx.js', (): unknown => ({ sfx: new Proxy({}, { get: (): () => void => (): void => { return; } }) }));
vi.mock('../player/PlayerModel.js', (): unknown => ({ PlayerModel: class { readonly stub = true; } }));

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
