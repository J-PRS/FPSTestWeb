/** Force helpers split out of movement.ts - the water dome, tether
 *  snare, and air-control blocks of the deterministic movement sim.
 *  Free functions over public MoveState so both ends replay the same
 *  integration bit-for-bit. */

import { dhypot2 } from './dmath.ts';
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
