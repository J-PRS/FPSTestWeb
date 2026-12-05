/**
 * tumble - the ONE pickup-tumble integrator. C5 client-mirror pilot:
 * RoomPickups (server authority) and Nugget.serverTumble (client replica)
 * used to carry hand-mirrored copies of this loop, and every fix had to
 * land twice or the rests diverged into a nugrest snap (the 2026-11-28
 * hover bug was exactly that - a ground-verdict gate patched in both
 * files). Now the loop exists once; the hosts only supply the ground
 * function and the settle side-effects.
 *
 * Invariants the mirror depends on - do not relax them:
 * - Fixed 50ms cells: friction bleed composes identically at any input
 *   dt partition. Variable chunks made the bleed partition-sensitive and
 *   rests diverged meters under jitter.
 * - Settle is a GROUND verdict: a slow hop apex also reads all-axes-quiet
 *   mid-flight, and freezing there is the hover-gem bug - only a step
 *   that clamped pos to gy may end the tumble.
 * - vy never bleeds: a vertical airbrake is what made drops read floaty.
 */
import { GRAVITY } from './movement.js';
import { NUG_TUMBLE } from './pickups.js';

/** Minimal vector shape - plain server Vec3 and THREE.Vector3 both fit. */
export interface TumVec { x: number; y: number; z: number }

export interface TumbleState {
  pos: TumVec;
  vel: TumVec;
  /** Cell accumulator - MUST be zeroed by the host on every relaunch /
   *  knock edge, or the 50ms grid phases differently per end and bounce
   *  chaos turns a sub-cell offset into a meters-scale rest divergence. */
  tacc: number;
}

/**
 * Advance the tumble by dt (accumulated into fixed 50ms cells).
 * `groundAt` is the drawn-chord ground height WITHOUT the lift - the
 * lift is added inside so neither host can forget it. Returns true when
 * the gem settled during this run; `onSettle` fires once inside the
 * settling cell, before the loop exits - the server broadcasts its rest
 * edge there, the client walks the rest onto a climbable grade.
 */
export function tumbleRun(
  s: TumbleState,
  dt: number,
  groundAt: (x: number, z: number) => number,
  onSettle?: (s: TumbleState) => void,
  onCell?: (s: TumbleState) => void,
): boolean {
  // A zero-vel gem never accumulates - the server's authoritative truth
  // is that only a knock/launch edge starts a tumble. (Spawn edges
  // arrive pre-grounded, so nothing visible hangs.)
  if (s.vel.x === 0 && s.vel.y === 0 && s.vel.z === 0) {return false;}
  let settled = false;
  s.tacc += dt;
  while (s.tacc >= 0.05 && (s.vel.x !== 0 || s.vel.z !== 0 || s.vel.y !== 0)) {
    // Cell start, before integration - the client replica copies its
    // render-lerp anchor (prevPos) here; the server passes nothing.
    onCell?.(s);
    s.tacc -= 0.05;
    if (tumbleCell(s, groundAt)) {
      settled = true;
      onSettle?.(s);
    }
  }
  return settled;
}

/** One fixed 50ms cell: integrate, gravity, contact, bleed, settle
 *  verdict. Returns true when this cell settled the gem (the caller
 *  fires the host's settle side-effects). */
function tumbleCell(s: TumbleState, groundAt: (x: number, z: number) => number): boolean {
  const step = 0.05;
  const bleed = Math.max(0, 1 - NUG_TUMBLE.friction * step);
  // Pre-gravity vy IS the impact speed - it carried the gem into the
  // ground this cell. Measuring the reflection off post-gravity vy adds
  // a fixed chop kick (0.45 x g x step) to every bounce - a limit-cycle
  // energy pump that kept sub-cell bounces alive forever.
  const vyIn = s.vel.y;
  s.pos.x += s.vel.x * step;
  s.pos.y += s.vel.y * step;
  s.pos.z += s.vel.z * step;
  s.vel.y += GRAVITY * step;
  const gy = groundAt(s.pos.x, s.pos.z) + NUG_TUMBLE.groundLift;
  if (s.pos.y < gy) {
    s.pos.y = gy;
    // Bounce, not stick: a falling gem hops (vy reflects), only a
    // near-rest contact actually grounds it. The restCap kills
    // invisible micro-hops: in the cell-quantized regime the measured
    // impact is dominated by the gravity chop, not impact energy, so
    // restitution alone never damps below the settle window.
    const refl = -vyIn * NUG_TUMBLE.restitution;
    s.vel.y = vyIn < -NUG_TUMBLE.settle && refl >= NUG_TUMBLE.restCap ? refl : 0;
  }
  s.vel.x *= bleed;
  s.vel.z *= bleed;
  const quiet = Math.abs(s.vel.x) < NUG_TUMBLE.settle
    && Math.abs(s.vel.y) < NUG_TUMBLE.settle
    && Math.abs(s.vel.z) < NUG_TUMBLE.settle;
  if (s.pos.y > gy || !quiet) {return false;}
  s.vel.x = 0;
  s.vel.y = 0;
  s.vel.z = 0;
  s.tacc = 0;
  return true;
}
