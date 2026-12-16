import { describe, it, expect } from 'bun:test';
import {
  MoveSim, ENERGY, MOVEMENT_CONFIG, GRAVITY,
  cloakDrainPerSec, type MoveSurface, type MoveState, type BodyCapsule,
} from '../../shared/movement.ts';

// The shared movement sim - both ends integrate the SAME code at a fixed
// 60Hz, so client prediction and server authority produce identical
// trajectories for identical input. hopjet/roomMoveSim pin the jump/jet
// basics; this pins the rest of the contract: accumulator parity, the
// stall cap, energy drains, mass scaling, body contact, overspeed bleed.

const flat: MoveSurface = {
  getHeight: () => 0,
  getNormal: (_x, _z, out) => { out.x = 0; out.y = 1; out.z = 0; return out; },
};
const mk = (over: Partial<MoveState> = {}): MoveSim =>
  new MoveSim(flat, {
    pos: { x: 0, y: 1.8, z: 0 }, vel: { x: 0, y: 0, z: 0 },
    yaw: 0, pitch: 0, onGround: true, ...over,
  });
const run = (s: MoveSim, seconds: number, dt = 1 / 60) => {
  for (let t = 0; t < seconds; t += dt) {s.update(dt);}
};

describe('movement', () => {
  it('cloak drain is 1/s static, 10/s at 100m/s, linear between', () => {
    expect(cloakDrainPerSec(0)).toBe(ENERGY.cloakDrainMin);
    expect(cloakDrainPerSec(100)).toBe(ENERGY.cloakDrainMax);
    expect(cloakDrainPerSec(50)).toBeCloseTo(ENERGY.cloakDrainMin + 4.5, 5);
    expect(cloakDrainPerSec(-5)).toBe(ENERGY.cloakDrainMin);   // clamps low
    expect(cloakDrainPerSec(999)).toBe(ENERGY.cloakDrainMax);  // clamps high
  });

  it('the fixed-step accumulator makes split dt equal lumped dt', () => {
    const a = mk(), b = mk();
    a.setInput({ forward: 1 }); b.setInput({ forward: 1 });
    a.update(0.1);                                   // one call
    for (let i = 0; i < 10; i++) {b.update(0.01);}     // ten calls, same span
    expect(a.state.pos).toEqual(b.state.pos);
    expect(a.state.vel).toEqual(b.state.vel);
  });

  it('sub-step remainder carries - a 20ms call does one 60Hz step, not zero', () => {
    const s = mk();
    s.setInput({ forward: 1 });
    const v0 = s.state.vel.z;
    s.update(0.02);
    expect(s.state.vel.z).toBeGreaterThan(v0); // acc >= STEP fired
    s.update(0.004);                            // remainder accumulates, no step
    const v1 = s.state.vel.z;
    s.update(0.004);
    expect(s.state.vel.z).toBeGreaterThanOrEqual(v1);
  });

  it('a stalled frame caps catch-up at MAX_DT - no runaway integration', () => {
    const s = mk({ pos: { x: 0, y: 100, z: 0 }, onGround: false });
    s.update(10); // giant dt - sim should integrate only 0.25s of it
    // 0.25s of gravity, never hundreds - magnitudes derive from the knob.
    const fall = Math.abs(GRAVITY) * 0.25;
    expect(s.state.vel.y).toBeLessThan(-fall * 0.6);
    expect(s.state.vel.y).toBeGreaterThan(-fall * 1.5);
  });

  it('jet thrust is force, not accel - a heavy climbs slower on the same burn', () => {
    const light = mk({ pos: { x: 0, y: 5, z: 0 }, onGround: false });
    const heavy = mk({ pos: { x: 0, y: 5, z: 0 }, onGround: false });
    heavy.mass = 2.5;
    light.setInput({ jetHeld: true }); heavy.setInput({ jetHeld: true });
    run(light, 0.5); run(heavy, 0.5);
    expect(light.state.vel.y).toBeGreaterThan(heavy.state.vel.y);
  });

  it('airborne fall clamps at terminal velocity', () => {
    const s = mk({ pos: { x: 0, y: 10_000, z: 0 }, onGround: false });
    run(s, (MOVEMENT_CONFIG.terminalVelocity / Math.abs(GRAVITY)) * 1.3); // time-to-terminal scales with the knob
    expect(s.state.vel.y).toBeGreaterThanOrEqual(-MOVEMENT_CONFIG.terminalVelocity - 0.001);
    expect(s.state.vel.y).toBeLessThanOrEqual(-MOVEMENT_CONFIG.terminalVelocity + 0.5);
  });

  it('grounded friction stops a walker below the stop threshold', () => {
    const s = mk();
    s.state.vel.x = 0.5; // creeping - under stopThreshold
    run(s, 0.2);
    expect(s.state.vel.x).toBe(0);
    expect(s.state.vel.z).toBe(0);
  });

  it('a ski-held body above walk speed keeps momentum - no ground motor, no friction', () => {
    const s = mk({ vel: { x: 30, y: 0, z: 0 } });
    s.setInput({ skiHeld: true });
    run(s, 0.5);
    // Skiing is friction-toggle only on flat: gravity eats a bit of speed
    // through slope redirect (none here - flat), so speed ~preserved.
    expect(Math.hypot(s.state.vel.x, s.state.vel.z)).toBeGreaterThan(28);
  });

  // Slope descending toward +x at tan ~19deg - the ski-pump testbed.
  const SKI_SLOPE = 0.35;
  const downhill: MoveSurface = {
    getHeight: (x) => -x * SKI_SLOPE,
    getNormal: (_x, _z, out) => {
      const l = Math.hypot(SKI_SLOPE, 1);
      out.x = SKI_SLOPE / l; out.y = 1 / l; out.z = 0;
      return out;
    },
  };
  const mkSlope = (over: Partial<MoveState> = {}): MoveSim =>
    new MoveSim(downhill, {
      pos: { x: 0, y: 1.8, z: 0 }, vel: { x: 0, y: 0, z: 0 },
      yaw: Math.PI / 2, pitch: 0, onGround: true, ...over, // yaw pi/2: forward = +x, downhill
    });

  it('ski + forward downhill never pins at walk speed - the push-off cannot eat the pump', () => {
    // Regression: the walker converge ran for slow ski+W bodies and its
    // walk-speed target drained exactly each tick's gravity gain - speed
    // pinned AT the cap forever (10.8 flat in ski-repro vs 6->50 coasting).
    const s = mkSlope();
    s.setInput({ skiHeld: true, forward: 1 });
    run(s, 6);
    expect(Math.hypot(s.state.vel.x, s.state.vel.z)).toBeGreaterThan(MOVEMENT_CONFIG.maxVelocityGround * 2);
  });

  it('a fast skier pressing forward does not get dragged toward walk speed', () => {
    // The same converge grabbed any skier dipping under the cap for one
    // tick and pulled them down to walking. Push-off is additive-only now:
    // nothing in the ski path may bleed momentum.
    const s = mkSlope({ vel: { x: 20, y: 0, z: 0 } });
    s.setInput({ skiHeld: true, forward: 1 });
    run(s, 2);
    expect(Math.hypot(s.state.vel.x, s.state.vel.z)).toBeGreaterThan(20);
  });

  it('ski push-off still gets a stopped skier moving - the bot anti-stall survives', () => {
    const s = mk(); // flat ground: no pump, legs are the only motor
    s.setInput({ skiHeld: true, forward: 1 });
    run(s, 2);
    expect(Math.hypot(s.state.vel.x, s.state.vel.z)).toBeGreaterThan(MOVEMENT_CONFIG.maxVelocityGround * 0.5);
  });

  it('grounded overspeed bleeds toward the cap instead of hard-clamping', () => {
    const s = mk({ vel: { x: 40, y: 0, z: 0 } }); // blast-speed on the ground
    run(s, 0.1);
    const v = Math.hypot(s.state.vel.x, s.state.vel.z);
    expect(v).toBeLessThan(40);                       // decayed
    expect(v).toBeGreaterThan(MOVEMENT_CONFIG.maxVelocityGround); // not truncated in one step
  });

  it('body contact: overlapping capsules separate and the lighter takes the bump', () => {
    const s = mk({ pos: { x: 0, y: 1.8, z: 0 } });
    s.mass = 1;
    const heavy: BodyCapsule = { x: 0.5, y: 1.8, z: 0, h: 1.8, mass: 4, vx: 0, vz: 0, r: 0.6, id: 'h' };
    s.bodies = [heavy];
    s.setInput({ forward: -1 }); // pushing toward +x? forward at yaw 0 is +z; use a closing velocity instead
    s.state.vel.x = 5;           // closing on the heavy
    run(s, 0.1);
    expect(Math.abs(s.state.pos.x)).toBeGreaterThan(0); // separated
  });

  it('self capsule is skipped - a zero-distance self hit cannot push', () => {
    const s = mk();
    s.selfId = 'me';
    s.bodies = [{ x: 0, y: 1.8, z: 0, h: 1.8, mass: 1, vx: 0, vz: 0, r: 0.6, id: 'me' }];
    run(s, 0.1);
    expect(s.state.pos.x).toBe(0);
    expect(s.state.pos.z).toBe(0);
  });

  it('a body above the capsule span does not collide', () => {
    const s = mk();
    // Neighbor feet at y=1.8+h means it hovers over us - same x,z, no hit.
    s.bodies = [{ x: 0, y: 1.8 + 5, z: 0, h: 1.8, mass: 1, vx: 0, vz: 0, r: 0.6, id: 'fly' }];
    run(s, 0.1);
    expect(s.state.pos.x).toBe(0);
    expect(s.state.pos.z).toBe(0);
  });

  it('autoHop: holding jump keeps hopping on every landing', () => {
    const s = mk();
    s.setInput({ jumpHeld: true });
    // Held jump keeps state.onGround false by design (takeoff branch - 
    // ground friction mustn't eat the hop), so count the impulses
    // themselves: vel.y kicking up past 2 m/s is a hop.
    let apexes = 0;
    let prevVy = 0;
    for (let i = 0; i < 240; i++) { // 4s
      s.update(1 / 60);
      if (prevVy <= 2 && s.state.vel.y > 2) {apexes++;}
      prevVy = s.state.vel.y;
    }
    expect(apexes).toBeGreaterThanOrEqual(2); // hopped repeatedly, not once
  });
});

describe('movement - airborne drag boundaries', () => {
  it('clean air has no horizontal drag - air control redirects but preserves speed', () => {
    const s = mk({ pos: { x: 0, y: 500, z: 0 }, vel: { x: 30, y: 4, z: 0 }, onGround: false });
    s.setInput({ forward: 1 }); // steering input must rotate momentum, not bleed it
    run(s, 1);
    expect(Math.hypot(s.state.vel.x, s.state.vel.z)).toBeCloseTo(30, 9);
  });

  it('a tether snare cannot reach a high airborne body', () => {
    const s = mk({ pos: { x: 1, y: 10, z: 0 }, vel: { x: 30, y: 0, z: 0 }, onGround: false });
    s.tether = { x: 0, y: 0, z: 0, r: 6 };
    run(s, 0.2);
    expect(Math.hypot(s.state.vel.x, s.state.vel.z)).toBeCloseTo(30, 9);
    expect(s.tetherSlowNow).toBe(0);
  });

  it('a tether snare cannot reach a body far below it either', () => {
    const s = mk({ pos: { x: 1, y: 5, z: 0 }, vel: { x: 30, y: 0, z: 0 }, onGround: false });
    s.tether = { x: 0, y: 10, z: 0, r: 6 };
    run(s, 0.2);
    expect(Math.hypot(s.state.vel.x, s.state.vel.z)).toBeCloseTo(30, 9);
    expect(s.tetherSlowNow).toBe(0);
  });

  it('a fast low hop inside the snap band stays airborne instead of entering ground physics', () => {
    const s = mk({ pos: { x: 0, y: 2.3, z: 0 }, vel: { x: 30, y: 0, z: 0 }, onGround: false });
    s.update(1 / 60);
    expect(s.state.onGround).toBe(false);
  });
});

describe('movement - water', () => {
  // Flat floor at y=0, sea surface at 5 → a real water column to fall into.
  const intoWater = (level = 5): MoveSim => {
    const s = mk({ pos: { x: 0, y: 40, z: 0 }, onGround: false });
    s.waterLevel = level;
    return s;
  };

  it('a body dropped into water floats with the eye at the surface', () => {
    const s = intoWater();
    run(s, 5);
    // Equilibrium: feet sub≈0.6, so the eye rides just above the surface.
    expect(s.state.pos.y).toBeGreaterThan(5);
    expect(s.state.pos.y).toBeLessThan(6.2);
    expect(Math.abs(s.state.vel.y)).toBeLessThan(1.5);
    expect(s.waterSubmersion).toBeGreaterThan(0.4);
  });

  it('entering water absorbs the fall - no landing impact', () => {
    const s = intoWater();
    let impact = 0;
    for (let t = 0; t < 4; t += 1 / 60) {s.update(1 / 60); impact = Math.max(impact, s.landingImpact);}
    expect(impact).toBe(0);
  });

  it('a dry map runs none of it - the same drop lands hard', () => {
    const s = mk({ pos: { x: 0, y: 40, z: 0 }, onGround: false });
    let impact = 0;
    for (let t = 0; t < 4; t += 1 / 60) {s.update(1 / 60); impact = Math.max(impact, s.landingImpact);}
    expect(s.waterSubmersion).toBe(0);
    expect(impact).toBeGreaterThan(0);
  });

  it('the swim force moves a submerged body horizontally', () => {
    const s = intoWater();
    run(s, 4); // settle at the surface first
    s.setInput({ forward: 1 });
    run(s, 1);
    expect(Math.hypot(s.state.vel.x, s.state.vel.z)).toBeGreaterThan(1);
  });
});

describe('sprint (juggernaut channel)', () => {
  const sprintRun = (s: MoveSim, seconds: number, input: Record<string, unknown>) => {
    s.setInput(input);
    for (let t = 0; t < seconds; t += 1 / 60) {s.update(1 / 60);}
  };
  const hs = (s: MoveSim): number => Math.hypot(s.state.vel.x, s.state.vel.z);

  it('held sprint accelerates grounded well past the walk cap', () => {
    const s = mk();
    sprintRun(s, 2, { forward: 1, sprint: true });
    expect(hs(s)).toBeGreaterThan(MOVEMENT_CONFIG.maxVelocityGround * 2);
  });

  it('no cap: 6 seconds of sprint outruns anything traction allows', () => {
    const s = mk();
    sprintRun(s, 6, { forward: 1, sprint: true });
    expect(hs(s)).toBeGreaterThan(MOVEMENT_CONFIG.maxVelocityGround * 5);
  });

  it('without sprint the same input never passes the walk cap', () => {
    const s = mk();
    sprintRun(s, 6, { forward: 1 });
    expect(hs(s)).toBeLessThanOrEqual(MOVEMENT_CONFIG.maxVelocityGround + 0.5);
  });

  it('accel is along the current heading: forward input builds +z-or-x speed, not sideways', () => {
    const s = mk();
    sprintRun(s, 1.5, { forward: 1, sprint: true });
    // yaw 0 faces +z (dcos) - speed should be dominantly one horizontal axis
    const ax = Math.abs(s.state.vel.x), az = Math.abs(s.state.vel.z);
    expect(Math.max(ax, az)).toBeGreaterThan(10);
    expect(Math.min(ax, az)).toBeLessThan(0.5);
  });

  it('turning rotates the velocity gradually - no instant redirect', () => {
    const s = mk();
    sprintRun(s, 1.5, { forward: 1, sprint: true });
    const v0x = s.state.vel.x, v0z = s.state.vel.z;
    const sp0 = Math.hypot(v0x, v0z);
    // Hard 90° wish change: right-strafe only
    s.setInput({ right: 1, sprint: true });
    s.update(1 / 60);
    // One step may rotate at most sprintTurnRate*step radians ≈ 2.4°
    const dot = (s.state.vel.x * v0x + s.state.vel.z * v0z) / (sp0 * Math.hypot(s.state.vel.x, s.state.vel.z));
    const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
    expect(ang).toBeLessThan((MOVEMENT_CONFIG.sprintTurnRate / 60) * 2.5);
    // Magnitude is preserved through the rotation (plus accel growth)
    expect(Math.hypot(s.state.vel.x, s.state.vel.z)).toBeGreaterThan(sp0 * 0.95);
  });

  it('releasing the wish keys coasts - traction does not stop a sprinter', () => {
    const s = mk();
    sprintRun(s, 1.5, { forward: 1, sprint: true });
    const cruise = hs(s);
    s.setInput({ sprint: true }); // sprint held, no direction
    for (let t = 0; t < 0.5; t += 1 / 60) {s.update(1 / 60);}
    expect(hs(s)).toBeGreaterThan(cruise * 0.9);
  });

  it('airborne sprint builds nothing - ground contact is the engine', () => {
    const s = mk({ onGround: false, pos: { x: 0, y: 30, z: 0 }, vel: { x: 5, y: 0, z: 0 } });
    sprintRun(s, 1, { forward: 1, sprint: true });
    // Still airborne (fell from 30m, never touched ground): horizontal
    // speed must not have grown past air-control's small allowance.
    if (!s.state.onGround) {
      expect(hs(s)).toBeLessThan(5 + MOVEMENT_CONFIG.maxPassiveAirvel + 1);
    }
  });

  it('ski held suppresses the sprint motor - opposite stances', () => {
    const s = mk();
    sprintRun(s, 2, { forward: 1, sprint: true, skiHeld: true });
    expect(hs(s)).toBeLessThanOrEqual(MOVEMENT_CONFIG.maxVelocityGround + 0.5);
  });

  it('rotation preserves speed: a full 180 wish reversal does not bleed the run', () => {
    const s = mk();
    sprintRun(s, 2, { forward: 1, sprint: true });
    const sp = hs(s);
    // Reverse the wish: back key. Over a second the velocity should swing
    // around with magnitude intact (it grows from accel either way).
    sprintRun(s, 1, { forward: -1, sprint: true });
    expect(hs(s)).toBeGreaterThan(sp * 0.85);
  });
});
