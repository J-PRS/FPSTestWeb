/** Force helpers split out of movement.ts - the water dome, tether
 *  snare, and air-control blocks of the deterministic movement sim.
 *  Free functions over public MoveState so both ends replay the same
 *  integration bit-for-bit. */

import { dhypot2, dhypot3 } from './dmath.ts';
import { MOVEMENT_CONFIG, tetherSlow, type MoveState } from './movementCore.ts';

/** Magnitude-preserving air control (Tribes-style lateral shift). */
export function airControl(s: MoveState, dir: { x: number; y: number; z: number }): void {
  const shift = { x: dir.x * MOVEMENT_CONFIG.airControl, y: 0, z: dir.z * MOVEMENT_CONFIG.airControl };
  const startY = s.vel.y;
  s.vel.y = 0;
  const startMag = Math.max(dhypot2(s.vel.x, s.vel.z), MOVEMENT_CONFIG.maxPassiveAirvel);
  s.vel.x += shift.x; s.vel.z += shift.z;
  const mag = dhypot2(s.vel.x, s.vel.z);
  if (mag > startMag && mag > 0) { s.vel.x *= startMag / mag; s.vel.z *= startMag / mag; }
  s.vel.y = startY;
}

/** Water dome (the watersphere pack) - a pocket of sea standing on the
 *  ground. The dome's top is a hemisphere over its centre, so the
 *  water surface at horizontal distance d is y + sqrt(r^2-d^2): a body
 *  at the centre stands fully under it, a body at the rim is dry.
 *  All-axis exponential damp like the sea's drag, plus a horizontal
 *  cap - no buoyancy (nothing floats out of a puddle) and no
 *  fall-damage waiver (a puddle is not a safe landing). The cap is
 *  what slows a skier: inside the dome a body tops out at the cap
 *  instead of its class speed. */
export function domeDrag(s: MoveState, eyeHeight: number, dm: { x: number; y: number; z: number; r: number } | undefined, dt: number): void {
  if (dm === undefined) {return;}
  const ddx = s.pos.x - dm.x, ddz = s.pos.z - dm.z;
  const d2 = ddx * ddx + ddz * ddz;
  if (d2 >= dm.r * dm.r) {return;}
  const surf = dm.y + Math.sqrt(dm.r * dm.r - d2);
  const depth = surf - (s.pos.y - eyeHeight);
  if (depth <= 0) {return;}
  const sub = Math.min(depth / eyeHeight, 1);
  const k = Math.max(0, 1 - MOVEMENT_CONFIG.waterDomeDrag * sub * dt);
  s.vel.x *= k; s.vel.y *= k; s.vel.z *= k;
  const hs = dhypot2(s.vel.x, s.vel.z);
  const cap = MOVEMENT_CONFIG.waterDomeSpeed * sub;
  if (hs > cap && hs > 0) {
    const f = cap / hs;
    s.vel.x *= f; s.vel.z *= f;
  }
}

/** Is the body close enough vertically for the ground snare to reach it?
 *  The trap has a planar ring AND a vertical band - without that half it
 *  was an invisible drag column through the whole sky and floor. */
export function tetherInVerticalReach(posY: number, eyeHeight: number, tt: { y: number }): boolean {
  return posY - eyeHeight < tt.y + MOVEMENT_CONFIG.tetherHeight
    && posY > tt.y - MOVEMENT_CONFIG.tetherHeight;
}

/** Tether snare: only the OUTWARD radial component inside the ring is
 *  bled - walking in and strafing along the ring are free, the drag
 *  lands when you try to leave. Full stop bleeds the whole radial push
 *  so a crawl can't creep past the rim on drag rounding.
 *  Returns the slow fraction when the bleed fired, -1 otherwise (the
 *  caller tracks it on the sim for the wire). */
export function tetherDrag(s: MoveState, tt: { x: number; y: number; z: number; r: number } | undefined, dt: number): number {
  if (tt === undefined) {return -1;}
  const tdx = s.pos.x - tt.x, tdz = s.pos.z - tt.z;
  const rr = tdx * tdx + tdz * tdz;
  const hs = dhypot2(s.vel.x, s.vel.z);
  const rad = tdx * s.vel.x + tdz * s.vel.z;
  if (rr >= tt.r * tt.r || rr <= 0 || rad <= 0) {return -1;}
  const f = tetherSlow(hs);
  // vRad = vel*rhat - the outward share, cut by the slow fraction.
  // Tangential motion is untouched: you circle the snare freely.
  const inv = 1 / Math.sqrt(rr);
  const vRad = rad * inv;
  const bleed = f >= 1 ? vRad : vRad * f * dt;
  s.vel.x -= tdx * inv * bleed; s.vel.z -= tdz * inv * bleed;
  return f;
}

/** Swinging chain (belt Chain): a taut-only rope constraint ported from
 *  the 1997 QuakeC swinging hook (hook.qc HookBehavior). The rope pulls
 *  along its own axis and nothing else, so tangential momentum - the
 *  pendulum - is never touched. Only the radial (in/out) share is
 *  managed, and only while the body sits past the paid-out length:
 *  slack rope = free fall, taut rope = soft spring.
 *  - Moving AWAY past length: full spring pull, and past a hard
 *    over-stretch the outward velocity share is deleted outright (the
 *    no-slingshot rule - you cannot pump escape speed on a chain).
 *  - Moving TOWARD (or hanging still): only the deficit is added -
 *    excess*K minus your own closing speed - so the rope never fights
 *    a fast reel-in.
 *  Returns true while the constraint applied force this step.
 *  payLen is the walk-paid extension (ropePay in MoveSim): the rope's
 *  effective length is len + payLen, so a loaded chain stays slack
 *  while paying out and hauls the body home as payLen bleeds to 0. */
export function ropePull(s: MoveState, rope: { x: number; y: number; z: number; len: number }, dt: number, payLen = 0): boolean {
  const rx = s.pos.x - rope.x, ry = s.pos.y - rope.y, rz = s.pos.z - rope.z;
  const dist = dhypot3(rx, ry, rz);
  const excess = dist - rope.len - payLen;
  if (dist <= 0 || excess <= 0) {return false;}
  const ux = rx / dist, uy = ry / dist, uz = rz / dist;
  const velPart = s.vel.x * ux + s.vel.y * uy + s.vel.z * uz; // + = moving away
  let accel: number;
  if (velPart > 0) {
    if (excess > MOVEMENT_CONFIG.chainKillStretch) {
      // Over-stretched: delete the outward share before the spring -
      // an inelastic clamp, the one place the rope bleeds energy.
      s.vel.x -= ux * velPart; s.vel.y -= uy * velPart; s.vel.z -= uz * velPart;
    }
    accel = excess * MOVEMENT_CONFIG.chainSpring;
  } else {
    accel = Math.max(0, excess * MOVEMENT_CONFIG.chainSpring - Math.abs(velPart));
  }
  // u points anchor->body (outward); the rope only ever pulls INWARD,
  // so the accel term subtracts. (First port had it backwards - the
  // "rope" was a repulsor; the scenario pull test caught it.)
  s.vel.x -= ux * accel * dt;
  s.vel.y -= uy * accel * dt;
  s.vel.z -= uz * accel * dt;
  return true;
}
