/* oxlint-disable typescript/no-explicit-any -- private-field stubs for the sim internals under test */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { RemoteInterp, type InterpHost } from '../entities/remoteInterp.js';
import { GRAVITY, MOVEMENT_CONFIG, MoveSim, type MoveSurface } from '../../../shared/movement.js';
import { classMass } from '../../../shared/botClasses.js';

// Stryker flagged lines 799-830 (simStep's jet-hold integration + the
// >40m drift pull-back) as surviving every deletion - these pin the
// correction math the canary test only grazes.

const mkHost = (): InterpHost => ({
  position: new THREE.Vector3(),
  previousPosition: new THREE.Vector3(),
  rotation: { yaw: 0, pitch: 0, roll: 0 },
  velocity: new THREE.Vector3(),
  serverVelocity: new THREE.Vector3(),
  terrain: null, playerId: 'dbg', armorClass: 'medium',
});

const mkRi = (): RemoteInterp => {
  const ri = new RemoteInterp(mkHost());
  // Fresh wire stamp - the uncertainty brake only engages past ~600ms of
  // silence; these tests pin the correction math, not the brake.
  (ri as any).lastUpdateTime = Date.now();
  return ri;
};

const step = (ri: RemoteInterp, dt: number): void => { (ri as any).simStep(dt); };
const vel = (ri: RemoteInterp): THREE.Vector3 => (ri as any).simulatedVelocity;

describe('remoteInterp simStep - dead-reckoning correction math', (): void => {
  it('gravity integrates every step', (): void => {
    const ri = mkRi();
    step(ri, 0.1);
    expect(vel(ri).y).toBeCloseTo(GRAVITY * 0.1, 6);
  });

  it('held wireJet adds thrust on top of gravity', (): void => {
    const idle = mkRi();
    step(idle, 0.1);
    const jetted = mkRi();
    (jetted as any).h.wireJet = true;
    step(jetted, 0.1);
    // Jet force minus same gravity - strictly less fall than the free body.
    expect(vel(jetted).y).toBeGreaterThan(vel(idle).y);
    expect(vel(jetted).y).toBeCloseTo(
      GRAVITY * 0.1 + MOVEMENT_CONFIG.jetForceUp * 0.1 / classMass('medium'), 6);
  });

  it('drift >40m strips the outward velocity component only', (): void => {
    const ri = mkRi();
    (ri as any).h.position.set(50, 60, 0);          // 50m out along +x
    (ri as any).lastServerPosition.set(0, 60, 0);   // wire truth at origin
    vel(ri).set(10, 0, 4);                          // +x outward, +z tangent
    step(ri, 0.016);
    // The +x push is removed (tiny residual: drift > 40 by the post-
    // integration position, so ux isn't exactly -1); z survives intact.
    expect(Math.abs(vel(ri).x)).toBeLessThan(0.1);
    expect(vel(ri).z).toBeCloseTo(4, 1); // tangential z survives within the uz bleed
  });

  it('drift >40m keeps inward velocity - the cap is not a freeze', (): void => {
    const ri = mkRi();
    (ri as any).h.position.set(50, 60, 0);
    (ri as any).lastServerPosition.set(0, 60, 0);
    vel(ri).set(-10, 0, 0); // already heading back to the wire
    step(ri, 0.016);
    expect(vel(ri).x).toBeCloseTo(-10, 5); // closing speed untouched
  });

  it('drift under the cap leaves velocity alone', (): void => {
    const ri = mkRi();
    (ri as any).h.position.set(10, 60, 0); // 10m < 40m cap, drift ⊥ velocity
    (ri as any).lastServerPosition.set(0, 60, 0);
    vel(ri).set(0, 0, 10); // tangential - neither the ring nor the lead cap bite
    step(ri, 0.016);
    expect(vel(ri).z).toBeCloseTo(10, 5);
  });

  it('lead cap stalls a ghost ahead of the wire head', (): void => {
    const ri = mkRi();
    (ri as any).h.position.set(3, 60, 0);     // 3m ahead along +x of wire
    (ri as any).lastServerPosition.set(0, 60, 0);
    vel(ri).set(10, 0, 2);                     // +x forward, +z tangential
    step(ri, 0.016);
    // Forward component stripped (gravity's -y dt survives the math);
    // tangential slide lives so the drift can turn off-path.
    expect(Math.abs(vel(ri).x)).toBeLessThan(0.5);
    expect(vel(ri).z).toBeCloseTo(2, 0.5);
  });

  it('lead cap spares behind-wire drift - that lag is rewindable', (): void => {
    const ri = mkRi();
    (ri as any).h.position.set(-3, 60, 0);    // 3m BEHIND wire along -x
    (ri as any).lastServerPosition.set(0, 60, 0);
    vel(ri).set(10, 0, 0);                     // moving toward wire head
    step(ri, 0.016);
    expect(vel(ri).x).toBeCloseTo(10, 5); // closing speed untouched
  });

  it('lead cap ignores sub-0.5m leads - the seed jitter zone', (): void => {
    const ri = mkRi();
    (ri as any).h.position.set(0.3, 60, 0);
    (ri as any).lastServerPosition.set(0, 60, 0);
    vel(ri).set(10, 0, 0);
    step(ri, 0.016);
    expect(vel(ri).x).toBeCloseTo(10, 5);
  });
});


  it('jet thrust dies past the fuel-burn ceiling of silence', (): void => {
    const dry = mkRi();
    (dry as any).h.wireJet = true;
    (dry as any).lastUpdateTime = Date.now() - 5000; // 5s silent > 4s tank
    step(dry, 0.1);
    const idle = mkRi();
    (idle as any).lastUpdateTime = Date.now() - 5000;
    step(idle, 0.1);
    expect(vel(dry).y).toBeCloseTo(vel(idle).y, 6); // no thrust edge over a free body
  });

describe('remoteInterp simStep - uncertainty brake', (): void => {
  it('bleeds XZ cruise past ~600ms silence, leaves Y alone', (): void => {
    const ri = mkRi();
    (ri as any).lastUpdateTime = Date.now() - 1000;
    vel(ri).set(10, 0, 8);
    step(ri, 0.016);
    const b = Math.exp(-0.016 / 0.45);
    expect(vel(ri).x).toBeCloseTo(10 * b, 5);
    expect(vel(ri).z).toBeCloseTo(8 * b, 5);
    expect(vel(ri).y).toBeCloseTo(GRAVITY * 0.016, 6);
  });

  it('fresh wire stamp leaves cruise untouched', (): void => {
    const ri = mkRi(); // mkRi stamps lastUpdateTime = now
    vel(ri).set(10, 0, 8);
    step(ri, 0.016);
    expect(vel(ri).x).toBeCloseTo(10, 5);
    expect(vel(ri).z).toBeCloseTo(8, 5);
  });
});

describe('remoteInterp simStep - stale frozen-feed ghost', (): void => {
  const staleRi = (): RemoteInterp => {
    const ri = mkRi();
    (ri as any).h.staleHidden = true;
    // Frozen wire record at the origin - the last claim the rewind validates.
    (ri as any).net.latestPos = (out: THREE.Vector3): THREE.Vector3 => out.set(0, 60, 0);
    return ri;
  };

  it('undoes gravity - a stale ghost must not sink off its frozen truth', (): void => {
    const ri = staleRi();
    step(ri, 0.1);
    expect(Math.abs(vel(ri).y)).toBeLessThan(0.001);
  });

  it('bleeds velocity on every axis, including a downward fall', (): void => {
    const ri = staleRi();
    vel(ri).set(10, -20, 5);
    step(ri, 0.1);
    expect(Math.abs(vel(ri).x)).toBeLessThan(10);
    expect(Math.abs(vel(ri).z)).toBeLessThan(5);
    expect(vel(ri).y).toBeGreaterThan(-20); // fall itself bleeds
  });

  it('kills the jet even when the wire bit froze held', (): void => {
    const ri = staleRi();
    (ri as any).h.wireJet = true;
    step(ri, 0.1);
    // Gravity undone + jet gated off + bleed: no thrust accumulation.
    expect(vel(ri).y).toBeLessThan(0.1);
  });

  it('glides the render back to the frozen wire record', (): void => {
    const ri = staleRi();
    (ri as any).h.position.set(30, 80, 0); // 36m diverged - the flyaway state
    for (let i = 0; i < 240; i += 1) { step(ri, 1 / 60); } // 4s of frames - tau 0.6s exponential needs ~3s to settle sub-meter
    const d = (ri as any).h.position.distanceTo(new THREE.Vector3(0, 60, 0));
    expect(d).toBeLessThan(1); // settled on the truth the rewind validates
  });
});


describe('remoteInterp traction - replicated input keys power the gap', (): void => {
  const flatTerrain = {
    getHeight: (): number => 0,
    getRenderedHeight: (): number => 0,
  };

  const groundedHost = (yaw: number): InterpHost => ({
    position: new THREE.Vector3(0, 2, 0), // eye height above flat ground (medium eye=2)
    previousPosition: new THREE.Vector3(),
    rotation: { yaw, pitch: 0, roll: 0 },
    velocity: new THREE.Vector3(),
    serverVelocity: new THREE.Vector3(),
    terrain: flatTerrain as never, playerId: 'dbg', armorClass: 'medium',
  });

  it('a held forward key powers the walker toward walk speed instead of bleeding to a stop', (): void => {
    const ri = new RemoteInterp(groundedHost(0));
    (ri as never as { lastUpdateTime: number }).lastUpdateTime = Date.now();
    (ri as never as { h: InterpHost }).h.wireMoveF = 1;
    (ri as never as { h: InterpHost }).h.wireMoveR = 0;
    // Start from standstill: after a second of steps the body must be
    //  moving along +z (yaw 0 faces +z) near the class walk cap - the
    //  old friction-only bleed would have kept it parked.
    for (let i = 0; i < 60; i += 1) { (ri as never as { simStep: (dt: number) => void }).simStep(1 / 60); }
    const v = (ri as never as { simVelocity: THREE.Vector3 }).simVelocity ?? vel(ri);
    const hz = Math.hypot(v.x, v.z);
    const cap = MOVEMENT_CONFIG.maxVelocityGround * (11 / 12);
    expect(hz).toBeGreaterThan(cap * 0.8);
    expect(v.z).toBeGreaterThan(0);
  });

  it('a skiing remote on a downhill slope ACCELERATES through the gap - slope redirect, not vel.y zeroing', (): void => {
    // Linear 0.3-grade slope falling away toward +x: height drops as x
    //  grows, so a body sliding +x is sliding downhill.
    const slope = { getHeight: (x: number, _z: number): number => -x * 0.3, getRenderedHeight: (x: number, _z: number): number => -x * 0.3 };
    const host: InterpHost = {
      position: new THREE.Vector3(0, 2, 0),
      previousPosition: new THREE.Vector3(),
      rotation: { yaw: Math.PI / 2, pitch: 0, roll: 0 }, // facing +x
      velocity: new THREE.Vector3(),
      serverVelocity: new THREE.Vector3(),
      terrain: slope as never,
      playerId: 'dbg', armorClass: 'medium',
    };
    const ri = new RemoteInterp(host);
    (ri as never as { lastUpdateTime: number }).lastUpdateTime = Date.now();
    (ri as never as { h: InterpHost }).h.wireSki = true;
    (ri as never as { h: InterpHost }).h.wireMoveF = 1; // skiers hold forward
    // 15 m/s is past the medium walk cap: ski-traction exempts overspeed
    //  entirely (frictionless), so NO input force can raise the speed -
    //  only slope-converted gravity can. That is what makes the test
    //  discriminate the redirect from the old vel.y=0 clamp.
    vel(ri).set(15, -2, 0);
    const before = Math.hypot(vel(ri).x, vel(ri).z);
    // 30 steps = 0.5s - inside the uncertainty-brake horizon so the test
    //  isolates slope physics, not the past-600ms fiction bleed.
    for (let i = 0; i < 30; i += 1) { (ri as never as { simStep: (dt: number) => void }).simStep(1 / 60); }
    const after = Math.hypot(vel(ri).x, vel(ri).z);
    // Half a second on a 0.3 grade: gravity along the face gains speed
    //  fast through contact. The old vel.y=0 clamp bled every downhill
    //  skier's gravity into nothing, failing this outright.
    expect(after).toBeGreaterThan(before + 0.5);
  });

  it('a sprinting runner blows PAST the walk cap instead of converging to it', (): void => {
    const ri = new RemoteInterp(groundedHost(0));
    (ri as never as { lastUpdateTime: number }).lastUpdateTime = Date.now();
    (ri as never as { h: InterpHost }).h.wireMoveF = 1;
    (ri as never as { h: InterpHost }).h.wireMoveSprint = true;
    vel(ri).set(0, 0, 10);
    const cap = MOVEMENT_CONFIG.maxVelocityGround * (11 / 12);
    for (let i = 0; i < 60; i += 1) { (ri as never as { simStep: (dt: number) => void }).simStep(1 / 60); }
    const hz = Math.hypot(vel(ri).x, vel(ri).z);
    expect(hz).toBeGreaterThan(cap);
  });

  it('airborne keys redirect the arc without pumping speed past the cap', (): void => {
    const host = groundedHost(0);
    host.position.set(0, 50, 0); // high above the flat field - airborne
    const ri = new RemoteInterp(host);
    (ri as never as { lastUpdateTime: number }).lastUpdateTime = Date.now();
    (ri as never as { h: InterpHost }).h.wireMoveF = 1; // wish +z
    vel(ri).set(8, 0, 0); // cruising +x
    for (let i = 0; i < 30; i += 1) { (ri as never as { simStep: (dt: number) => void }).simStep(1 / 60); }
    const v = vel(ri);
    // Half a second of steering: measurable bend toward +z, and the
    //  horizontal magnitude must not exceed the passive cap machinery.
    expect(v.z).toBeGreaterThan(0.5);
    expect(Math.hypot(v.x, v.z)).toBeLessThanOrEqual(Math.max(8, MOVEMENT_CONFIG.maxPassiveAirvel) + 0.01);
  });

  it('a slope jump with input aligned to the fall line gains the horizontal orientation kick', (): void => {
    const slope = { getHeight: (x: number, _z: number): number => -x * 0.3, getRenderedHeight: (x: number, _z: number): number => -x * 0.3 };
    const host: InterpHost = {
      position: new THREE.Vector3(0, 1.98, 0), // a hair into contact so the clamp engages
      previousPosition: new THREE.Vector3(),
      rotation: { yaw: Math.PI / 2, pitch: 0, roll: 0 }, // facing +x = downhill
      velocity: new THREE.Vector3(),
      serverVelocity: new THREE.Vector3(),
      terrain: slope as never,
      playerId: 'dbg', armorClass: 'medium',
    };
    const ri = new RemoteInterp(host);
    (ri as never as { lastUpdateTime: number }).lastUpdateTime = Date.now();
    (ri as never as { h: InterpHost }).h.wireMoveJump = true;
    (ri as never as { h: InterpHost }).h.wireMoveF = 1;
    vel(ri).set(0, 0, 0);
    (ri as never as { simStep: (dt: number) => void }).simStep(1 / 60);
    // Facing downhill on the fall line: the orientation term is positive,
    //  so the kick adds horizontal +x velocity on top of the vertical.
    expect(vel(ri).x).toBeGreaterThan(0.5);
    expect(vel(ri).y).toBeGreaterThan(MOVEMENT_CONFIG.jumpSpeed * 0.5);
  });

  it('a held jump key launches the grounded ghost - auto-hop mirror', (): void => {
    const ri = new RemoteInterp(groundedHost(0));
    (ri as never as { lastUpdateTime: number }).lastUpdateTime = Date.now();
    (ri as never as { h: InterpHost }).h.wireMoveJump = true;
    (ri as never as { simStep: (dt: number) => void }).simStep(1 / 60);
    // After the first clamped step the ghost must be rising at jump speed
    //  minus one gravity step, not glued at zero.
    expect(vel(ri).y).toBeGreaterThan(MOVEMENT_CONFIG.jumpSpeed * 0.5);
  });

  it('released keys converge the runner to a stop', (): void => {
    const ri = new RemoteInterp(groundedHost(0));
    (ri as never as { lastUpdateTime: number }).lastUpdateTime = Date.now();
    vel(ri).set(0, 0, 10);
    for (let i = 0; i < 60; i += 1) { (ri as never as { simStep: (dt: number) => void }).simStep(1 / 60); }
    const hz = Math.hypot(vel(ri).x, vel(ri).z);
    expect(hz).toBeLessThan(2);
  });
});


describe('remoteInterp traction conformance vs the real MoveSim', (): void => {
  const flat: MoveSurface = {
    getHeight: (): number => 0,
    getNormal: (_x, _z, out): Vec3LikeT => { out.x = 0; out.y = 1; out.z = 0; return out; },
  };
  type Vec3LikeT = { x: number; y: number; z: number };

  const flatHost = (): InterpHost => ({
    position: new THREE.Vector3(0, 2, 0),
    previousPosition: new THREE.Vector3(),
    rotation: { yaw: 0, pitch: 0, roll: 0 },
    velocity: new THREE.Vector3(),
    serverVelocity: new THREE.Vector3(),
    terrain: { getHeight: (): number => 0, getRenderedHeight: (): number => 0 } as never,
    playerId: 'dbg', armorClass: 'medium',
  });

  it('a powered walker converges to the same speed the real sim reaches on flat ground', (): void => {
    // Ground truth: the shared sim, medium, forward held, flat plane.
    const truth = new MoveSim(flat, { pos: { x: 0, y: 2, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, onGround: true });
    truth.speedScale = 11 / 12;
    truth.mass = 1.15;
    truth.eyeHeight = 2;
    truth.bodyRadius = 0.65;
    truth.setInput({ forward: 1, right: 0, jumpHeld: false, skiHeld: false, jetHeld: false });
    for (let i = 0; i < 60; i += 1) { truth.update(1 / 60); }
    const truthSpeed = Math.hypot(truth.state.vel.x, truth.state.vel.z);

    // The DR ghost on the same keys.
    const ri = new RemoteInterp(flatHost());
    (ri as never as { lastUpdateTime: number }).lastUpdateTime = Date.now();
    (ri as never as { h: InterpHost }).h.wireMoveF = 1;
    for (let i = 0; i < 60; i += 1) { (ri as never as { simStep: (dt: number) => void }).simStep(1 / 60); }
    const v = vel(ri);
    const drSpeed = Math.hypot(v.x, v.z);

    // Same physics within 10% - the flat-plane assumption costs a little
    //  band/contact nuance, it must not cost speed scale or direction.
    expect(Math.abs(drSpeed - truthSpeed) / Math.max(truthSpeed, 1)).toBeLessThan(0.1);
  });

  it('a released walker stops on the same timescale as the real sim', (): void => {
    const truth = new MoveSim(flat, { pos: { x: 0, y: 2, z: 0 }, vel: { x: 0, y: 0, z: 8 }, yaw: 0, pitch: 0, onGround: true });
    truth.speedScale = 11 / 12;
    truth.mass = 1.15;
    truth.setInput({ forward: 0, right: 0, jumpHeld: false, skiHeld: false, jetHeld: false });
    for (let i = 0; i < 60; i += 1) { truth.update(1 / 60); }
    const truthSpeed = Math.hypot(truth.state.vel.x, truth.state.vel.z);

    const host = flatHost();
    const ri = new RemoteInterp(host);
    (ri as never as { lastUpdateTime: number }).lastUpdateTime = Date.now();
    vel(ri).set(0, 0, 8);
    for (let i = 0; i < 60; i += 1) { (ri as never as { simStep: (dt: number) => void }).simStep(1 / 60); }
    const drSpeed = Math.hypot(vel(ri).x, vel(ri).z);

    // Both nearly stopped; absolute speeds small enough that the ratio
    //  test is noise - assert both under 2 m/s and within 1 m/s of each other.
    expect(truthSpeed).toBeLessThan(2);
    expect(drSpeed).toBeLessThan(2);
    expect(Math.abs(drSpeed - truthSpeed)).toBeLessThan(1);
  });
});


describe('remoteInterp end-to-end conformance on hilly terrain', (): void => {
  // Same deterministic hilly field moveReplay uses - enough slope for
  //  skiing physics to dominate.
  const hilly: MoveSurface = {
    getHeight: (x, z): number => Math.sin(x * 0.02) * 8 + Math.cos(z * 0.015) * 5,
    getNormal: (x, z, out): { x: number; y: number; z: number } => {
      const e = 0.5;
      const h = (a: number, b: number): number => Math.sin(a * 0.02) * 8 + Math.cos(b * 0.015) * 5;
      const nx = (h(x + e, z) - h(x - e, z)) / (2 * e);
      const nz = (h(x, z + e) - h(x, z - e)) / (2 * e);
      out.x = -nx; out.y = 1; out.z = -nz;
      const len = Math.hypot(out.x, out.y, out.z);
      out.x /= len; out.y /= len; out.z /= len;
      return out;
    },
  };

  it('a skiing body extrapolated through a 300ms wire gap stays within 1m of the truth', (): void => {
    // Truth: the shared sim, medium, skiing downhill-ish with forward held.
    const truth = new MoveSim(hilly, { pos: { x: 10, y: 40, z: -20 }, vel: { x: 22, y: 0, z: -8 }, yaw: 1.1, pitch: 0, onGround: false });
    truth.speedScale = 11 / 12;
    truth.mass = 1.15;
    truth.eyeHeight = 2;
    truth.bodyRadius = 0.65;
    truth.setInput({ forward: 1, right: 0, jumpHeld: false, skiHeld: true, jetHeld: false });
    // Settle onto the terrain first so both sides start in contact.
    for (let i = 0; i < 90; i += 1) { truth.update(1 / 60); }

    // DR ghost: same pose/velocity at gap start, replicated keys wired.
    const st = truth.state;
    const host: InterpHost = {
      position: new THREE.Vector3(st.pos.x, st.pos.y, st.pos.z), // sim pos.y IS the eye point - no offset
      previousPosition: new THREE.Vector3(),
      rotation: { yaw: st.yaw, pitch: 0, roll: 0 },
      velocity: new THREE.Vector3(),
      serverVelocity: new THREE.Vector3(),
      terrain: { getHeight: (x: number, z: number): number => hilly.getHeight(x, z), getRenderedHeight: (x: number, z: number): number => hilly.getHeight(x, z) } as never,
      playerId: 'dbg', armorClass: 'medium',
    };
    const ri = new RemoteInterp(host);
    (ri as never as { lastUpdateTime: number }).lastUpdateTime = Date.now();
    vel(ri).set(st.vel.x, st.vel.y, st.vel.z);
    const { h } = ri as never as { h: InterpHost };
    h.wireSki = true;
    h.wireMoveF = 1;

    // 18 steps = 300ms of wire silence, both sides advancing together.
    for (let i = 0; i < 18; i += 1) {
      truth.update(1 / 60);
      (ri as never as { simStep: (dt: number) => void }).simStep(1 / 60);
    }
    const dx = host.position.x - truth.state.pos.x;
    const dy = host.position.y - truth.state.pos.y;
    const dz = host.position.z - truth.state.pos.z;
    const err = Math.hypot(dx, dy, dz);
    // The gap-only design brief: physics-shaped extrapolation should hold
    //  a skier within a meter over a full burst-loss window. The old
    //  friction-park ghost diverged several meters in this exact scenario.
    expect(err).toBeLessThan(1);
  });
});
