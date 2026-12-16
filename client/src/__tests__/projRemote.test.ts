import { describe, it, expect } from 'vitest';
import * as THREE from 'three';

import { tickRemote } from '../projectiles/projRemote';
import { Projectile } from '../projectiles/Projectile';
import { BOLT_CONFIG } from '../projectiles/index';
import type { ProjectileConfig } from '../projectiles/types';
import type { Terrain } from '../world/terrain';

const flatTerrain = { getHeight: (): number => 0 } as unknown as Terrain;

// Minimal SweepHost stand-in - tickRemote only reads config/canBounce/
// rayFired, runs sweepTerrain on pos/prevPos, then explode()/stickAt().
function remoteHost(config: Partial<ProjectileConfig>, from: [number, number, number], to: [number, number, number]): Projectile & { exploded: boolean; stuck: boolean; } {
  const h = {
    pos: new THREE.Vector3(...to),
    prevPos: new THREE.Vector3(...from),
    config: (((Object.assign({}, {bodyRadius: 0.2,terrainOffset: 0.3}, config))) as ProjectileConfig),
    canBounce: false,
    rayFired: false,
    exploded: false,
    stuck: false,
    hitPoint: new THREE.Vector3(),
    hitPointValid: false,
    glue: { stickAt: (): void => { h.stuck = true; } },
    explode(): void { h.exploded = true; },
  };
  return h as unknown as Projectile & { exploded: boolean; stuck: boolean };
}

describe('tickRemote', (): void => {
  it('pops a contact-fused replica (no armTime/bounce/stick/embed) on terrain', (): void => {
    // Plasma-shaped config: the server's destroy edge is a loss-prone
    // hint - without a terrain sweep the replica streaks ~870m through
    // the world until the 10s backstop.
    const h = remoteHost({}, [0, 5, 0], [0, -5, 0]);
    expect(tickRemote(h, flatTerrain)).toBe(true);
    expect(h.exploded).toBe(true);
  });

  it('leaves the same replica alive while airborne', (): void => {
    const h = remoteHost({}, [0, 5, 0], [10, 5, 0]);
    expect(tickRemote(h, flatTerrain)).toBe(false);
    expect(h.exploded).toBe(false);
  });
});

// A remote shell seeds renderOffset so it visibly leaves the shooter's
// rendered muzzle - the blend must converge on sim truth fast enough
// that dodgers never aim at the decoy.
describe('remote muzzle blend', (): void => {
  it('rendered converges on the true path inside ~200ms, pos never lies', (): void => {
    const scene = new THREE.Scene();
    const p = new Projectile(scene, new THREE.Vector3(0, 50, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(), BOLT_CONFIG);
    p.spawnedThisFrame = false;
    p.isRemote = true;
    p.renderOffset.set(0, 2, 3); // leash-width fake muzzle offset
    const dt = 1 / 60;
    for (let t = 0; t < 0.4; t += dt) {
      p.update(dt, flatTerrain);
      // Sim truth is untouched by the visual offset; rendered may lead
      // pos by the sub-cell ballistic remainder (cellAcc · vel ≤ 50ms
      // of flight) - the grid holds pos, the remainder draws the arc.
      const cellLead = p.vel.length() * 0.05;
      expect(p.rendered.distanceTo(p.pos)).toBeLessThanOrEqual(p.renderOffset.length() + cellLead + 1e-6);
    }
    // τ=0.05 exp decay: ~0.03% of the offset survives 400ms - invisible.
    // rendered still leads pos by the live cell remainder - assert the
    // blend (renderOffset), not the remainder, converged.
    expect(p.renderOffset.length()).toBeLessThan(1e-3);
    p.dispose();
  });
});

// Bounce keyframes: the replica reseats to the authority's post-bounce
// state and replays from the KEYFRAME epoch - chaos bounded to one
// inter-bounce segment instead of compounding across the ricochet chain.
describe('keyframeReseat', (): void => {
  function replica(age: number): { pos: THREE.Vector3; vel: THREE.Vector3; age: number; advances: number[]; advanceBy: (s: number) => void } {
    const advances: number[] = [];
    return {
      pos: new THREE.Vector3(99, 99, 99), // drifted garbage - must be overwritten
      vel: new THREE.Vector3(1, 1, 1),
      age,
      advances,
      advanceBy(seconds: number): void { advances.push(seconds); this.age += seconds; },
    };
  }

  it('snaps pos/vel exactly and replays only the measured delta', async (): Promise<void> => {
    const { keyframeReseat } = await import('../game/net/projectiles');
    const rp = replica(1.3); // drifted ahead of the keyframe epoch
    keyframeReseat({ rp, position: { x: 10, y: 30, z: -7 }, velocity: { x: 40, y: 12, z: -22 }, age: 1, elapsed: 1.1 });
    expect(rp.pos.x).toBe(10); expect(rp.pos.y).toBe(30); expect(rp.pos.z).toBe(-7);
    expect(rp.vel.x).toBe(40); expect(rp.vel.z).toBe(-22);
    expect(rp.advances.length).toBe(1); expect(rp.advances[0]).toBeCloseTo(0.1, 9); // elapsed - keyframe age, NOT elapsed - drifted age
    expect(rp.age).toBeCloseTo(1.1, 6);
  });

  it('never replays backwards when the replica is already past the keyframe', async (): Promise<void> => {
    const { keyframeReseat } = await import('../game/net/projectiles');
    const rp = replica(1.3);
    keyframeReseat({ rp, position: { x: 0, y: 5, z: 0 }, velocity: { x: 1, y: 0, z: 0 }, age: 1, elapsed: 0.95 });
    expect(rp.advances).toEqual([]); // negative delta refused - the snap alone corrects
    expect(rp.age).toBe(1); // clock still reseats to the keyframe epoch
  });

  it('drops backlogged bounce keyframes that a newer periodic frame supersedes', async (): Promise<void> => {
    const { keyframeReseat, kfLag } = await import('../game/net/projectiles');
    kfLag.baseSec = 0.01;
    kfLag.staleDrops = 0;
    const rp = replica(1.4);
    keyframeReseat({ rp, position: { x: 10, y: 30, z: -7 }, velocity: { x: 40, y: 12, z: -22 }, age: 1, elapsed: 1.4, bouncy: true, transit: 0.01 });
    expect(rp.pos.x).toBe(99); // obsolete pre-bounce truth must not rewind the replica
    expect(rp.advances).toEqual([]);
    expect(kfLag.staleDrops).toBe(1);
    keyframeReseat({ rp, position: { x: 10, y: 30, z: -7 }, velocity: { x: 40, y: 12, z: -22 }, age: 1, elapsed: 1.1, bouncy: true, transit: 0.01 });
    expect(rp.pos.x).toBe(10); // fresh keyframes still correct normally

    kfLag.baseSec = 0.01;
    const flat = replica(1.5);
    keyframeReseat({ rp: flat, position: { x: 10, y: 30, z: -7 }, velocity: { x: 40, y: 12, z: -22 }, age: 1, elapsed: 1.5, bouncy: false, transit: 0.01 });
    expect(flat.pos.x).toBe(99); // even exact flat extrapolation is obsolete once another periodic frame exists

    kfLag.baseSec = -1;
    const poisoned = replica(2.3);
    keyframeReseat({ rp: poisoned, position: { x: 10, y: 30, z: -7 }, velocity: { x: 40, y: 12, z: -22 }, age: 1, elapsed: 2.3, bouncy: true, transit: 1.3 });
    expect(poisoned.pos.x).toBe(99); // a backlog-inflated startup ping must not license the backlog itself
  });
});

// Echo projections must age velocity with the same gravity they displace
// position by: the bombard-class along-track death divergence (2-7m pure
// downrange splices) was reanchorTo/advanceBy restarting shells on stale
// vy - too-flat arcs that overshot the server's impact point downrange.
describe('ballistic echo projection', (): void => {
  const G = -20; // shared/movementCore GRAVITY
  const gravConfig = Object.assign({}, BOLT_CONFIG, { gravity: true }) as ProjectileConfig;

  function shellAt(origin: [number, number, number], vel: [number, number, number]): Projectile {
    const scene = new THREE.Scene();
    const p = new Projectile(scene, new THREE.Vector3(...origin), new THREE.Vector3(...vel).normalize(), new THREE.Vector3(), gravConfig);
    p.vel.set(...vel); // constructor composes dir·speed+inherit - test wants exact vel
    return p;
  }

  it('reanchorTo ages velocity by gravity·delta, not just position', (): void => {
    const p = shellAt([0, 50, 0], [60, 20, 0]);
    // Echo: server state at age 0.5. Replica clock already at 0.8.
    const echoPos = { x: 30, y: 55, z: 0 };
    const echoVel = { x: 60, y: 20 + G * 0.5, z: 0 }; // server vy at ITS age 0.5
    p.reanchorTo(echoPos, echoVel, 0.5, 0.8);
    const delta = 0.3;
    expect(p.pos.x).toBeCloseTo(echoPos.x + echoVel.x * delta, 6);
    expect(p.pos.y).toBeCloseTo(echoPos.y + echoVel.y * delta + 0.5 * G * delta * delta, 6);
    // The regression pin: vy must continue falling through the projection.
    expect(p.vel.y).toBeCloseTo(echoVel.y + G * delta, 6);
    expect(p.vel.x).toBeCloseTo(echoVel.x, 9);
    p.dispose();
  });

  it('reanchor and advance reset the fixed-cell remainder at their exact epoch', (): void => {
    const p = shellAt([0, 50, 0], [60, 20, 0]);
    (p as unknown as { cellAcc: number }).cellAcc = 0.037;
    p.reanchorTo({ x: 30, y: 55, z: 0 }, { x: 60, y: 10, z: 0 }, 0.5, 0.8);
    expect((p as unknown as { cellAcc: number }).cellAcc).toBe(0);
    (p as unknown as { cellAcc: number }).cellAcc = 0.031;
    p.advanceBy(0.1);
    expect((p as unknown as { cellAcc: number }).cellAcc).toBe(0);
    p.dispose();
  });

  it('rate-limits collision catch-up while the render remainder preserves wall-time flight', (): void => {
    const flat = Object.assign({}, gravConfig, { gravity: false }) as ProjectileConfig;
    const p = new Projectile(new THREE.Scene(), new THREE.Vector3(0, 50, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(), flat);
    p.vel.set(100, 0, 0);
    p.spawnedThisFrame = false;
    p.update(0.25, flatTerrain);
    expect(p.age).toBeCloseTo(0.1, 6); // two 50ms cells, not the whole 250ms backlog
    expect(p.pos.x).toBeCloseTo(10, 6);
    expect(p.rendered.x).toBeCloseTo(25, 6); // leftover cellAcc renders the exact free-flight arc
    p.update(1 / 60, flatTerrain);
    expect(p.age).toBeCloseTo(0.2, 6); // still bounded while repaying the backlog
    expect(p.rendered.x).toBeCloseTo(100 * (0.25 + 1 / 60), 5);
    p.dispose();
  });

  it('large authority splices converge on a bounded visual clock', (): void => {
    const p = shellAt([0, 50, 0], [60, 0, 0]);
    p.vel.set(60, 0, 0);
    p.renderOffset.set(42, 0, 0);
    p.update(0.05, flatTerrain);
    expect(p.renderOffset.length()).toBeLessThan(35); // uncapped 10%-speed decay would still be ~41.7m
    p.dispose();
  });

  it('advanceBy displaces ballistically and ages vy', (): void => {
    const p = shellAt([0, 50, 0], [60, 20, 0]);
    const vy0 = p.vel.y;
    p.advanceBy(0.25);
    expect(p.pos.x).toBeCloseTo(60 * 0.25, 6);
    expect(p.pos.y).toBeCloseTo(50 + vy0 * 0.25 + 0.5 * G * 0.25 * 0.25, 6);
    expect(p.vel.y).toBeCloseTo(vy0 + G * 0.25, 6);
    p.dispose();
  });

  it('advanceBy stays linear for gravity-free configs', (): void => {
    const scene = new THREE.Scene();
    const flat = Object.assign({}, gravConfig, { gravity: false }) as ProjectileConfig;
    const p = new Projectile(scene, new THREE.Vector3(0, 50, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(), flat);
    p.vel.set(100, 5, 0);
    p.advanceBy(0.3);
    expect(p.pos.y).toBeCloseTo(50 + 5 * 0.3, 6); // no gravity term
    expect(p.vel.y).toBeCloseTo(5, 9);
    p.dispose();
  });

  it('a reanchored shell re-joins the analytic arc within centimeters', (): void => {
    // End-to-end: fly a reference arc analytically; reanchor a shell onto
    // the mid-arc state the server would echo; step it with the real
    // integrator; the death position must sit on the reference arc.
    const v0 = { x: 55, y: 30, z: -12 };
    const origin = { x: 100, y: 40, z: 200 };
    const analytic = (t: number): { x: number; y: number; z: number } => ({
      x: origin.x + v0.x * t,
      y: origin.y + v0.y * t + 0.5 * G * t * t,
      z: origin.z + v0.z * t,
    });
    const vyAt = (t: number): number => v0.y + G * t;
    // Server echo at t=0.4, replica clock at 0.65 (250ms uplink lead).
    const tEcho = 0.4, tClock = 0.65;
    const p = shellAt([origin.x, origin.y, origin.z], [v0.x, v0.y, v0.z]);
    p.reanchorTo(
      Object.assign(analytic(tEcho), {}),
      { x: v0.x, y: vyAt(tEcho), z: v0.z },
      tEcho, tClock,
    );
    // Reanchor must land exactly on the analytic arc at the clock age.
    const want0 = analytic(tClock);
    expect(p.pos.x).toBeCloseTo(want0.x, 4);
    expect(p.pos.y).toBeCloseTo(want0.y, 4);
    expect(p.pos.z).toBeCloseTo(want0.z, 4);
    // Step forward 0.5s feeding exact 50ms cells - the sim quantizes pos
    // to the fixed grid (remainder renders ballistically), so wall-fed dt
    // would measure the cell remainder, not physics. Both ends share the
    // semi-implicit Euler arc: vel first, then pos - replicate it exactly.
    const dt = 0.05;
    const steps = 10;
    const t0 = p.age;
    p.update(dt, flatTerrain); // spawn frame: the first update is consumed without a cell step
    let ex = p.pos.x, ey = p.pos.y, ez = p.pos.z, evy = p.vel.y;
    const evx = p.vel.x, evz = p.vel.z;
    for (let i = 0; i < steps; i += 1) {
      evy += G * dt; ex += evx * dt; ey += evy * dt; ez += evz * dt;
      p.update(dt, flatTerrain);
    }
    void t0;
    const err = Math.hypot(p.pos.x - ex, p.pos.y - ey, p.pos.z - ez);
    expect(err).toBeLessThan(0.02);
    p.dispose();
  });
});

// The sign conventions every projection in the netcode/demo relies on.
// GRAVITY is negative; the quadratic term is always +0.5·G·t². Two
// historical sign flips (demo teleport detect, bind-splice birthErr)
// came from writing it as a magnitude.
describe('ballistic projection sign conventions', (): void => {
  const G = -20;

  it('forward projection of a rising shell peaks then descends', (): void => {
    const y0 = 100, vy0 = 10, t = 1;
    const y = y0 + vy0 * t + 0.5 * G * t * t;
    expect(y).toBeCloseTo(100 + 10 - 10, 9); // back to launch height at t=1
    const yHalf = y0 + vy0 * 0.5 + 0.5 * G * 0.25;
    expect(yHalf).toBeGreaterThan(y0); // still above at the apex window
  });

  it('back-projection from END velocity recovers the birth height', (): void => {
    // Shell launched at vy0=10 measured at t=0.5 (vy=0 at apex): the
    // correct back-projection is y0 = y(t) - vy(t)·t + 0.5·G·t².
    const y0 = 100, vy0 = 10, t = 0.5;
    const yt = y0 + vy0 * t + 0.5 * G * t * t;
    const vyt = vy0 + G * t;
    const recovered = yt - vyt * t + 0.5 * G * t * t;
    expect(recovered).toBeCloseTo(y0, 9);
    // The historical wrong-sign version is off by g·t² - meters at
    // echo ages, which is how the sign flip was caught.
    const wrongSign = yt - vyt * t - 0.5 * G * t * t;
    expect(Math.abs(wrongSign - y0)).toBeGreaterThan(2);
  });
});
