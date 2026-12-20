import { describe, it, expect } from 'vitest';
import { encodeTickPlayer, decodeTickFrame, encodeTickFrame, WIRE_TICK, WireIdRoster } from '../../../shared/wire';

/** Wire noise budgets: every lossy encoding is tested against what its
 *  CONSUMER can tolerate, never against the encoder's own quantum. The
 *  2026-12-20 POS_Q footgun (4cm grid vibrating straight-line motion for
 *  free, int32 cost identical at 1mm) survived because the round-trip
 *  tests measured decode drift within POS_Q/2 - circular, passes at any
 *  quantum. These budgets are the perceptual/physical ceilings instead:
 *  a regression here is a regression players can see.
 *
 *  Budget derivations:
 *  - POSITION: render interpolation. Eye-visible positional noise at
 *    typical 5-30m view distances starts around 5mm; budget half that
 *    per axis so interp noise is invisible even at close range.
 *  - VELOCITY: hermite tangent error over a 50ms tick segment. A dv
 *    error displaces the segment midpoint by roughly dv * t / 2; at
 *    t=0.05 the midpoint moves dv/40 metres. Budget 2mm midpoint error.
 *  - ROTATION: aim displacement at 100m (sniping distance). Hitboxes
 *    are ~0.5m wide, so centimeters are free - but the budget pins the
 *    order of magnitude so a coarser grid can't slip in silently. */

const POS_BUDGET_M = 0.0025;
const VEL_HERMITE_BUDGET_M = 0.002;
const SEGMENT_S = 0.05;
const ROT_AIM_BUDGET_M = 0.02;
const ROT_RANGE_M = 100;

const roundtrip = (over: Partial<Parameters<typeof encodeTickPlayer>[0]>): ReturnType<typeof decodeTickFrame> => {
  const p = Object.assign({
    playerId: 'player_budget', position: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0 },
    velocity: { x: 0, y: 0, z: 0 }, health: 100, isDead: false, ping: 20, ski: 1,
  }, over);
  const frame = encodeTickFrame(0, 1, 0, [encodeTickPlayer(p)], WIRE_TICK);
  return decodeTickFrame(frame);
};

describe('wire noise budgets (perceptual, not implementation tolerance)', () => {
  it('position quantization error stays invisible to render interpolation', () => {
    // Worst-case grid victims: values sitting exactly between grid points.
    let worst = 0;
    for (let i = 0; i < 200; i += 1) {
      const x = (Math.random() - 0.5) * 2000;
      const y = (Math.random() - 0.5) * 500;
      const z = (Math.random() - 0.5) * 2000;
      const decoded = roundtrip({ position: { x, y, z } });
      const u = decoded!.updates[0]!;
      const err = Math.max(Math.abs(u.position.x - x), Math.abs(u.position.y - y), Math.abs(u.position.z - z));
      worst = Math.max(worst, err);
    }
    expect(worst).toBeLessThanOrEqual(POS_BUDGET_M);
  });

  it('straight-line motion: quantized endpoints never decorrelate the path beyond budget', () => {
    // The POS_Q regression shape: constant velocity means consecutive
    // positions lie on a line; quantization noise must not push any
    // sample off the line by more than the position budget.
    const vel = { x: 23.7, y: -1.2, z: 41.05 };
    let worstLateral = 0;
    for (let i = 0; i < 60; i += 1) {
      const t = i * SEGMENT_S;
      const pos = { x: vel.x * t, y: vel.y * t + 40, z: vel.z * t };
      const decoded = roundtrip({ position: pos, velocity: vel });
      const u = decoded!.updates[0]!;
      // Lateral deviation = error perpendicular to the motion direction.
      const err = { x: u.position.x - pos.x, y: u.position.y - pos.y, z: u.position.z - pos.z };
      const speed = Math.hypot(vel.x, vel.y, vel.z);
      const along = (err.x * vel.x + err.y * vel.y + err.z * vel.z) / speed;
      const lateral = Math.sqrt(Math.max(0, err.x ** 2 + err.y ** 2 + err.z ** 2 - along * along));
      worstLateral = Math.max(worstLateral, lateral);
    }
    expect(worstLateral).toBeLessThanOrEqual(POS_BUDGET_M);
  });

  it('velocity quantization: hermite midpoint displacement stays under 2mm per 50ms segment', () => {
    let worstDv = 0;
    for (let i = 0; i < 200; i += 1) {
      const v = { x: (Math.random() - 0.5) * 160, y: (Math.random() - 0.5) * 60, z: (Math.random() - 0.5) * 160 };
      const decoded = roundtrip({ velocity: v });
      const u = decoded!.updates[0]!;
      worstDv = Math.max(worstDv,
        Math.abs(u.velocity.x - v.x), Math.abs(u.velocity.y - v.y), Math.abs(u.velocity.z - v.z));
    }
    // Midpoint displacement of a hermite segment from tangent error ~ dv*t/2.
    const midpointError = worstDv * SEGMENT_S / 2;
    expect(midpointError).toBeLessThanOrEqual(VEL_HERMITE_BUDGET_M);
  });

  it('rotation quantization: aim displacement at 100m stays centimeter-scale', () => {
    let worstYawErr = 0;
    let worstPitchErr = 0;
    for (let i = 0; i < 200; i += 1) {
      const yaw = (Math.random() - 0.5) * Math.PI * 2;
      const pitch = (Math.random() - 0.5) * Math.PI * 0.9;
      const decoded = roundtrip({ rotation: { yaw, pitch } });
      const u = decoded!.updates[0]!;
      // Yaw wraps - compare on the circle.
      let dy = Math.abs(u.rotation.yaw - (((yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)));
      if (dy > Math.PI) {dy = Math.PI * 2 - dy;}
      worstYawErr = Math.max(worstYawErr, dy);
      worstPitchErr = Math.max(worstPitchErr, Math.abs(u.rotation.pitch - pitch));
    }
    expect(worstYawErr * ROT_RANGE_M).toBeLessThanOrEqual(ROT_AIM_BUDGET_M);
    expect(worstPitchErr * ROT_RANGE_M).toBeLessThanOrEqual(ROT_AIM_BUDGET_M);
  });

  it('velocity int16 range covers every reachable player speed with headroom', () => {
    // packVel saturates at ±3276.7 m/s - unreachable in physics - but a
    // future quantum change must not shrink the playable envelope.
    const fast = { x: 200, y: -100, z: 300 };
    const decoded = roundtrip({ velocity: fast });
    const u = decoded!.updates[0]!;
    expect(Math.abs(u.velocity.x - fast.x)).toBeLessThan(0.1);
    expect(Math.abs(u.velocity.z - fast.z)).toBeLessThan(0.1);
  });
});

// WireIdRoster import kept so this file fails loudly if the tick import
// surface reshuffles (the budgets measure the real encode path).
void WireIdRoster;
