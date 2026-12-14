// hopperBrain - the Hopper's two-state brain, shared verbatim by the
// server tick (authoritative online) and the client offline/local sim.
// Ported from the Turretter creature with JP's one decoupling: the
// FOLLOW target is the owner, the SHOOT target is the nearest enemy.
// State of the port:
//   planted: scans enemies inside range, lobs solved low-arc bolts.
//   air:     inert ballistic hop - cannot steer or fire. Damage model
//            (planted half / air triple) lives in the damage paths.
// Hops trigger when the owner outruns the leash past the dwell floor,
// and (verbatim) when the shot is terrain-blocked or in the depression
// blind zone - repositioning hops aim at engagement geometry.
import { GRAVITY } from './movement.ts';
import { DEPLOY_ITEMS } from './deployItems.ts';
import { datan, dcos, dsin, dhypot2 } from './dmath.ts';

export interface Vec3Like { x: number; y: number; z: number }

export interface HopperState {
  air: boolean;
  vx: number; vy: number; vz: number;
  dwell: number;
  fireCd: number;
}

export interface HopperEnv {
  /** Terrain height at (x, z) - server heightfield or client terrain. */
  groundAt(x: number, z: number): number;
  /** Owner position + velocity, null when dead/gone. */
  owner(): (Vec3Like & { vx: number; vy: number; vz: number }) | null;
  /** Live enemies in any range - pos + velocity for the lead solve. */
  foes(): { pos: Vec3Like; vel: Vec3Like }[];
  /** Hop launched: broadcast/FX hook. pos/vel are copies. */
  onHop(pos: Vec3Like, vel: Vec3Like): void;
  /** Landed: broadcast/FX hook. pos is a copy. */
  onLand(pos: Vec3Like): void;
  /** Bolt fired: vel = solved launch velocity, aim = the led target
   *  point the blast is scheduled at, flight = seconds to impact. */
  onFire(vel: Vec3Like, aim: Vec3Like, flight: number): void;
}

const H = DEPLOY_ITEMS.hopper;
const RANGE = H.range!;
const REFIRE = H.fireInterval!;
const RELAUNCH = H.relaunchRange!;
const MIN_DWELL = H.minDwell!;
const HOP_T = H.hopT!;
const BOLT_SPEED = H.projSpeed!;
const DEPRESS = -0.09; // mount depression limit, radians below horizontal

export function makeHopperState(): HopperState {
  return { air: false, vx: 0, vy: 0, vz: 0, dwell: 0, fireCd: 0 };
}

// --- the hop launcher: fixed flight time, solve the launch velocity ---
function launchHop(pos: Vec3Like, h: HopperState, env: HopperEnv, g: number, target: Vec3Like, leadVel?: Vec3Like): void {
  let ax = target.x, az = target.z;
  if (leadVel) { ax += leadVel.x * HOP_T * 0.7; az += leadVel.z * HOP_T * 0.7; }
  const dx = ax - pos.x, dz = az - pos.z;
  const dy = target.y - pos.y;
  h.vx = dx / HOP_T;
  h.vy = (dy + 0.5 * g * HOP_T * HOP_T) / HOP_T;
  h.vz = dz / HOP_T;
  h.air = true;
  env.onHop({ x: pos.x, y: pos.y, z: pos.z }, { x: h.vx, y: h.vy, z: h.vz });
}

// --- arc clearance (port of pathClear): 12-sample march of the solved
// bolt against the heightfield - a terrain-eaten arc is a blocked shot ---
function pathClear(pos: Vec3Like, muzzleY: number, vel: Vec3Like, g: number, env: HopperEnv, flight: number): boolean {
  // March only to impact. Sampling the full return-to-launch-height arc
  // rejects every flat-ground hit after the bolt has already reached its target.
  const tEnd = Math.min(1.5, flight);
  for (let i = 1; i <= 12; i += 1) {
    const tt = (i / 12) * tEnd;
    const x = pos.x + vel.x * tt;
    const z = pos.z + vel.z * tt;
    const y = muzzleY + vel.y * tt - 0.5 * g * tt * tt;
    if (y < env.groundAt(x, z) + 0.3) {return false;}
  }
  return true;
}

// --- shoot scan: nearest enemy in range, bolt solve, blind-zone and arc-clearance repositioning ---
function shootScan(pos: Vec3Like, h: HopperState, env: HopperEnv, owner: (Vec3Like & { vx: number; vy: number; vz: number }) | null, g: number, dt: number): void {
  // --- shoot scan: nearest enemy in range ---
  h.fireCd -= dt;
  if (h.fireCd > 0) {return;}
  let target: { pos: Vec3Like; vel: Vec3Like } | null = null;
  let bestD2 = RANGE * RANGE;
  for (const f of env.foes()) {
    const dx = f.pos.x - pos.x, dz = f.pos.z - pos.z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= bestD2) {continue;}
    bestD2 = d2; target = f;
  }
  if (!target) { h.fireCd = 0.3; return; }

  // --- bolt solve (port of solveBolt): fixed speed, low arc, led aim ---
  const muzzleY = pos.y + 1;
  const v = BOLT_SPEED;
  const pd = dhypot2(target.pos.x - pos.x, target.pos.z - pos.z) || 0.001;
  const lead = (pd / v) * 0.5;
  const ax = target.pos.x + target.vel.x * lead;
  const ay = target.pos.y + target.vel.y * lead;
  const az = target.pos.z + target.vel.z * lead;
  const dx = ax - pos.x, dz = az - pos.z;
  const dy = ay - muzzleY;
  const dist = dhypot2(dx, dz) || 0.001;
  const disc = v * v * v * v - g * (g * dist * dist + 2 * dy * v * v);
  if (disc < 0) { h.fireCd = REFIRE; return; } // beyond ballistic reach
  const theta = datan((v * v - Math.sqrt(disc)) / (g * dist));
  const cosT = dcos(theta), sinT = dsin(theta);
  const vel = { x: (dx / dist) * v * cosT, y: v * sinT, z: (dz / dist) * v * cosT };

  // --- depression blind zone (verbatim): hop to far-side engagement
  // geometry instead of firing into the hull ---
  if (theta < DEPRESS) {
    if (h.dwell >= MIN_DWELL) {
      let fx = pos.x - target.pos.x, fz = pos.z - target.pos.z;
      const fl = dhypot2(fx, fz);
      if (fl < 1e-2) { fx = 1; fz = 0; } else { fx /= fl; fz /= fl; }
      launchHop(pos, h, env, g, { x: target.pos.x + fx * RELAUNCH * 0.5, y: target.pos.y, z: target.pos.z + fz * RELAUNCH * 0.5 });
      return;
    }
    h.fireCd = 0.4;
    return;
  }

  // --- arc clearance (port of pathClear): terrain-eaten arcs reposition ---
  const flight = dist / (v * cosT);
  if (!pathClear(pos, muzzleY, vel, g, env, flight)) {
    if (h.dwell >= MIN_DWELL && owner) {
      launchHop(pos, h, env, g, owner, { x: owner.vx, y: owner.vy, z: owner.vz });
    } else {
      h.fireCd = 0.4;
    }
    return;
  }

  h.fireCd = REFIRE;
  env.onFire(vel, { x: ax, y: ay, z: az }, flight);
}

export function tickHopperBrain(pos: Vec3Like, h: HopperState, env: HopperEnv, dt: number): void {
  const g = Math.abs(GRAVITY);

  // --- air state: inert ballistic integration (port of updateAir) ---
  if (h.air) {
    h.vy += GRAVITY * dt;
    pos.x += h.vx * dt;
    pos.y += h.vy * dt;
    pos.z += h.vz * dt;
    const gy = env.groundAt(pos.x, pos.z);
    if (pos.y - H.bodyR * 0.5 <= gy) {
      pos.y = gy + H.bodyR * 0.5;
      h.air = false;
      h.dwell = 0;
      h.vx = 0; h.vy = 0; h.vz = 0;
      env.onLand({ x: pos.x, y: pos.y, z: pos.z });
    }
    return; // inert in flight - no scanning, no firing
  }

  h.dwell += dt;

  const owner = env.owner();

  // --- follow check: the owner outran the leash ---
  if (owner) {
    const odist = dhypot2(owner.x - pos.x, owner.z - pos.z);
    if (odist > RELAUNCH && h.dwell >= MIN_DWELL) {
      launchHop(pos, h, env, g, owner, { x: owner.vx, y: owner.vy, z: owner.vz });
      return;
    }
  }

  shootScan(pos, h, env, owner, g, dt);
}
