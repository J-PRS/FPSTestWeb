import * as THREE from 'three';
import { LG_RANGE, LG_CHAIN_RANGE, LG_BOUNCE_RANGE } from '../../core/config.js';
import { classCapsule } from '../../../../shared/botClasses.js';
import { HEALBEAM_SNAP, HEALBEAM_ATTACH_COS2 } from '../../../../shared/weapons.js';
import { segSolidHit } from '../../../../shared/solidWorld.js';
import { Projectile } from '../../projectiles/Projectile.js';
import type { WaterDome } from '../../../../shared/deployItems.js';
import type { CombatDeps } from '../combat.js';

// The honest hitscan ray family: terrain march + structure stop +
// target/player entry solves, plus the chain-fork pick. Both the damage
// tick AND the per-frame visual refresh run lgTrace - a stale tip
// between ticks is what detached the bolt on strafes.

// Ray scratch - exported: callers read _lgHit (contact), _lgO (eye) and
// _lgD (beam dir) straight after a trace.
export const _lgO = new THREE.Vector3();   // eye position - the honest ray
export const _lgD = new THREE.Vector3();
export const _lgHit = new THREE.Vector3();
const _lgBend = new THREE.Vector3(); // terrain-bounce corner, when bounced
const _lgD2 = new THREE.Vector3(); // bounce-pick scratch
const _lgGhost = new THREE.Vector3(); // ghost-epoch victim position
let _lgTransit = 0; // shooter transit - refreshed per trace call
const _lgP = new THREE.Vector3();   // terrain march point
const _lgTo = new THREE.Vector3();
const _lgTo2 = new THREE.Vector3(); // chain-pick scratch

// Chain pick - nearest OTHER live enemy within range of a contact point.
// Shared by the damage tick and the per-frame visual refresh so the arc
// and the damage always describe the same fork.
export function pickChain(deps: CombatDeps, from: THREE.Vector3, exclude: (typeof deps.targets)[number]): (typeof deps.targets)[number] | null {
  let best: (typeof deps.targets)[number] | null = null;
  let bestD2 = LG_CHAIN_RANGE * LG_CHAIN_RANGE;
  const cam = deps.lazyCamera();
  cam.getWorldDirection(_lgTo);
  for (const t of deps.targets) {
    if (t.dead || t === exclude) {continue;}
    // Front hemisphere only - a bolt can't arc backward through you,
    // and a fork to an enemy beside/behind draws a giant fan ACROSS
    // the view that reads as "the beam detached" (it did, sorta)
    _lgTo2.copy(t.pos).sub(cam.position);
    if (_lgTo2.dot(_lgTo) <= 0) {continue;}
    // Fork must continue FORWARD-ish along the bolt - a perpendicular
    // hop (bird overhead, enemy beside the contact) draws an arc into
    // the sky that reads as the beam detaching, not a chain
    _lgTo2.copy(t.pos).sub(from);
    if (_lgTo2.dot(_lgD) < _lgTo2.length() * 0.35) {continue;}
    const d2 = t.pos.distanceToSquared(from);
    if (d2 < bestD2) { bestD2 = d2; best = t; }
  }
  return best;
}

// Teammates pass through, same as the server's beamSweep default
// (includeTeammates=false): the authority never judges them, so latching
// the visual bolt on a friendly was a lie - the beam detached-looking
// attach point was a hit the server would never pay. Teamless/FFA remotes
// stay hittable. HealBeam is the exception: its paid contact IS a
// teammate, so it passes includeTeammates - enemies still register (they
// body-block the patient and the server pays nothing for that either).
function beamSkipsTeam(includeTeammates: boolean, team: string | undefined, localTeam: string | undefined): boolean {
  return !includeTeammates && team !== undefined && team === localTeam;
}

function tracePlayerHit(deps: CombatDeps, hitT: number, traceT: { t: number }, o: THREE.Vector3, d: THREE.Vector3, opts: Required<LgOpts>): string | null {
  traceT.t = hitT;
  let hitId: string | null = null;
  const wirePlayers = deps.lazyNetworkManager?.().getPlayers?.();
  for (const [pid, rp] of deps.world.remotePlayers) {
    if (rp.isDead) {continue;}
    const team = (rp as { team?: string }).team ?? wirePlayers?.get(pid)?.team;
    if (beamSkipsTeam(opts.includeTeammates, team, deps.world.localTeam)) {continue;}
    // Ray vs the class capsule (shared/botClasses - the same shape the
    // server validates) at the RENDERED position - absolute WYSIWYG
    // (JP 2026-12-17): the beam must connect exactly where the screen
    // shows the body. The server anchors validation to the painted
    // crosshair report (same rendered spot, uplinked at 20Hz) inside
    // the wire reachability gate, so testing the rendered victim here
    // IS testing what the authority validates. The pre-doctrine ghost
    // epoch survives only in the bounce pick below, whose server half
    // still rewinds - and the paint/report machinery never covered a
    // proximity arc anyway.
    const eye = rp.position;
    const entry = rayCapsuleEntry(eye, traceT.t, rp.armorClass, o, d, opts);
    if (entry !== null) { traceT.t = entry; hitId = pid; }
  }
  return hitId;
}




function traceTargetHit(deps: CombatDeps, hitT: number, traceT: { t: number }, o: THREE.Vector3, d: THREE.Vector3): (typeof deps.targets)[number] | null {
  traceT.t = hitT;
  let hit: (typeof deps.targets)[number] | null = null;
  for (const t of deps.targets) {
    if (t.dead) {continue;}
    _lgTo.copy(t.pos).sub(o);
    // Capsule bodies (totem): aim the test at the shaft's midpoint -
    // the feet-sphere misses a beam through the upper half entirely.
    if (t.capsuleTop) {_lgTo.y += t.capsuleTop * 0.5;}
    const proj = _lgTo.dot(d);
    if (proj < 0 || proj > traceT.t) {continue;}
    const entry = sphereEntry(traceT.t, (t.hitRadius ?? t.radius) + 0.45, proj);
    if (entry !== null) { traceT.t = entry; hit = t; }
  }
  return hit;
}



// Shared ray: eye + current camera forward → terrain march + nearest
// sphere hit. Both the damage tick AND the per-frame visual refresh run
// this - a stale tip between ticks is what detached the bolt on strafes.
/** First dome surface crossing in meters along the normalized ray -
 *  same math as the server's waterStop: hemisphere read as a sphere,
 *  crossings below the base plane don't count, a muzzle already inside
 *  discharges at zero. */
function waterTrace(o: THREE.Vector3, d: THREE.Vector3, maxT: number): { t: number; dome: WaterDome } | null {
  let best: { t: number; dome: WaterDome } | null = null;
  for (const dome of Projectile.waterDomes) {
    const dx = o.x - dome.x, dy = o.y - dome.y, dz = o.z - dome.z;
    const c = dx * dx + dy * dy + dz * dz - dome.r * dome.r;
    if (c < 0) {return { t: 0, dome };}
    const b = 2 * (dx * d.x + dy * d.y + dz * d.z);
    const disc = b * b - 4 * c; // dir is normalized - a = 1
    if (disc < 0) {continue;}
    const t = (-b - Math.sqrt(disc)) / 2;
    if (t < 0 || t > maxT) {continue;}
    if (o.y + d.y * t < dome.y) {continue;}
    if (!best || t < best.t) {best = { t, dome };}
  }
  return best;
}

type LgOpts = { range?: number; bounce?: boolean; includeTeammates?: boolean; snapPad?: number; coneCos2?: number };

export function lgTrace(deps: CombatDeps, cam: THREE.Camera, traceT: { t: number },
                        opts: LgOpts = {}): {
  hitT: number;
  hitTarget: (typeof deps.targets)[number] | null;
  hitPlayerId: string | null;
  /** Terrain-bounce corner - when set, the beam renders two legs and the
   *  hit pays half damage (server resolves the same skip). */
  bend: THREE.Vector3 | null;
  /** The dome the beam died against - lightning electrifies it. */
  water: WaterDome | null;
} {
  _lgO.copy(cam.position);
  cam.getWorldDirection(_lgD);
  // Server rewind = view + (victimPing-myPing)/2 - ghost sweeps judge
  // the victim at the adjudicated epoch, not the rendered one.
  const o = { range: LG_RANGE, bounce: true, includeTeammates: false, snapPad: HEALBEAM_SNAP, coneCos2: HEALBEAM_ATTACH_COS2, ...opts };
  _lgTransit = (deps.lazyNetworkManager?.()?.serverPingMs ?? deps.lazyNetworkManager?.()?.getPing?.() ?? 0) / 2;

  const world = worldStop(deps, o.range);
  return finishTrace(deps, traceT, world, o);
}

/** Entity leg of the shared ray: ray-vs-sphere target + player pick,
 *  then the single terrain bounce when only the field stopped the bolt. */
function finishTrace(deps: CombatDeps, traceT: { t: number }, world: { hitT: number; fieldT: number }, o: Required<LgOpts>): {
  hitT: number;
  hitTarget: (typeof deps.targets)[number] | null;
  hitPlayerId: string | null;
  bend: THREE.Vector3 | null;
  water: WaterDome | null;
} {
  let {hitT} = world;
  const {fieldT} = world;

  // Water caps the reach before any entity pick - bodies past the
  // surface are shielded because the beam never gets there.
  const water = waterTrace(_lgO, _lgD, hitT);
  const capT = water ? Math.min(hitT, Math.max(water.t, 0)) : hitT;

  // Targets: ray-vs-sphere, nearest wins - tip lands on the SURFACE entry
  // point (exact aim), never magnetized to the center
  const hitTarget = traceTargetHit(deps, capT, traceT, _lgO, _lgD);
  hitT = traceT.t;
  const hitPlayerId = tracePlayerHit(deps, hitT, traceT, _lgO, _lgD, o);
  hitT = traceT.t;

  _lgHit.copy(_lgO).addScaledVector(_lgD, hitT);

  // The beam dying at the surface outranks everything behind it - and
  // a discharge never bounces.
  if (water && water.t <= hitT + 1e-6 && hitTarget === null && hitPlayerId === null) {
    _lgHit.copy(_lgO).addScaledVector(_lgD, water.t);
    return { hitT: water.t, hitTarget: null, hitPlayerId: null, bend: null, water: water.dome };
  }

  // Terrain bounce: ground stopped the bolt (not a wall/hull, not an
  // entity) - skip off the slope once, ≤LG_BOUNCE_RANGE, half damage.
  // Mirrors the server's beamSweepRay leg-for-leg.
  if (o.bounce && !hitTarget && !hitPlayerId && fieldT < o.range && hitT === fieldT) {
    const bounced = bounceLeg(deps);
    if (bounced) {return { ...bounced, water: null };}
  }
  return { hitT, hitTarget, hitPlayerId, bend: null, water: null };
}

/** World stop for the shared ray: terrain march (1.5m steps + bisect of
 *  the last step - the coarse march alone can leave the tip buried
 *  ~1.5m inside a slope), then structures and deployable hulls contest
 *  the reach. fieldT = the terrain distance specifically - only a FIELD
 *  hit earns the bounce leg. */
function worldStop(deps: CombatDeps, range: number): { hitT: number; fieldT: number } {
  let hitT = range;
  let fieldT = range;
  for (let d = 1.5; d <= range; d += 1.5) {
    _lgP.copy(_lgO).addScaledVector(_lgD, d);
    if (_lgP.y < deps.lazyTerrain().getHeight(_lgP.x, _lgP.z)) {
      let lo = d - 1.5, hi = d;
      for (let i = 0; i < 6; i += 1) {
        const mid = (lo + hi) * 0.5;
        _lgP.copy(_lgO).addScaledVector(_lgD, mid);
        if (_lgP.y < deps.lazyTerrain().getHeight(_lgP.x, _lgP.z)) {hi = mid;} else {lo = mid;}
      }
      fieldT = lo; hitT = lo; break;
    }
  }

  // Structures: the beam stops at walls - a bolt that could pierce a
  // base would splash targets inside it (server rejects those claims).
  if (Projectile.solidColliders.length > 0) {
    _lgP.copy(_lgO).addScaledVector(_lgD, hitT);
    const sh = segSolidHit(_lgO, _lgP, Projectile.solidColliders, undefined, deps.world.localTeam);
    if (sh) {hitT *= sh.t;} // entry as a fraction of the current reach
  }

  // Deployable hulls contest the same lane - a turret body-blocks the
  // beam (projectiles already detonate on these via the contact sweep).
  if (Projectile.dynColliders.length > 0) {
    _lgP.copy(_lgO).addScaledVector(_lgD, hitT);
    const dh = segSolidHit(_lgO, _lgP, Projectile.dynColliders, undefined, deps.world.localTeam);
    if (dh) {hitT *= dh.t;}
  }
  return { hitT, fieldT };
}


// Second leg off the terrain hit in _lgHit: the bolt grounds, then arcs
// to the nearest enemy within LG_BOUNCE_RANGE of the contact - any angle
// (the server's beamSweepRay resolves the same pick). Null = nobody near.
function bounceLeg(deps: CombatDeps): {
  hitT: number;
  hitTarget: (typeof deps.targets)[number] | null;
  hitPlayerId: string | null;
  bend: THREE.Vector3;
} | null {
  _lgBend.copy(_lgHit);
  let bestD2 = LG_BOUNCE_RANGE * LG_BOUNCE_RANGE;
  let bTarget: (typeof deps.targets)[number] | null = null;
  let bPlayer: string | null = null;
  for (const t of deps.targets) {
    if (t.dead) {continue;}
    const d2 = _lgBend.distanceToSquared(t.pos) - (t.hitRadius ?? t.radius) ** 2;
    if (d2 < bestD2) { bestD2 = d2; bTarget = t; bPlayer = null; _lgTo.copy(t.pos); }
  }
  const picked = pickBouncePlayer(deps, bestD2);
  if (picked) { bPlayer = picked; bTarget = null; }
  if (!bTarget && !bPlayer) {return null;}
  _lgHit.copy(_lgTo);
  return { hitT: _lgBend.distanceTo(_lgHit), hitTarget: bTarget, hitPlayerId: bPlayer, bend: _lgBend };
}

/** Nearest live ENEMY remote within range of _lgBend - ghost-epoch
 *  capsule midpoint, same teammate pass-through as the straight leg and
 *  the server's bounce pick. Winner's midpoint lands in _lgTo. */
function pickBouncePlayer(deps: CombatDeps, initD2: number): string | null {
  const wirePlayers = deps.lazyNetworkManager?.().getPlayers?.();
  let pid: string | null = null;
  let bestD2 = initD2;
  for (const [id, rp] of deps.world.remotePlayers) {
    if (rp.isDead) {continue;}
    const team = (rp as { team?: string }).team ?? wirePlayers?.get(id)?.team;
    if (team !== undefined && team === deps.world.localTeam) {continue;}
    // Ghost epoch (server's lag-comp rewind), not the rendered body -
    // eye height; measure to the capsule midpoint so a contact at the
    // feet still catches a standing enemy.
    const cap = classCapsule(rp.armorClass);
    const gp = rp.ghostPosition?.(_lgGhost, _lgTransit) ?? rp.position;
    _lgD2.set(gp.x, gp.y - cap.eye + cap.height * 0.5, gp.z);
    const d2 = _lgBend.distanceToSquared(_lgD2) - cap.radius * cap.radius;
    if (d2 < bestD2) { bestD2 = d2; pid = id; _lgTo.copy(_lgD2); }
  }
  return pid;
}

// Ray-vs-sphere entry distance along _lgD for the to-target vector in
// _lgTo; null when the ray misses or the sphere sits behind the tip.
// Beam is thin but not needle-thin - callers pad the radius.
function sphereEntry(hitT: number, r: number, proj: number): number | null {
  const perp2 = _lgTo.lengthSq() - proj * proj;
  if (perp2 >= r * r) {return null;}
  const entry = proj - Math.sqrt(r * r - perp2); // surface, not center
  return entry < hitT ? Math.max(entry, 0) : null;
}



/** Entry distance along _lgD for the player capsule at eyePos, or null.
 *  Closest-approach between the ray and the capsule's vertical axis
 *  segment, then back off the surface by sqrt(r²-d²) - the standard
 *  capsule-beam solve (exact for horizontal rays, ≤cm error for steep
 *  ones vs a true cylindrical cast). */
function rayCapsuleEntry(eyePos: THREE.Vector3, hitT: number, cls: string | undefined, o: THREE.Vector3, d: THREE.Vector3, opts: Required<LgOpts>): number | null {
  const cap = classCapsule(cls);
  // Heal intents magnetize (snapPad, same pad the server applies);
  // damage beams stay thin at +0.2.
  const capPad = cap.radius + (opts.includeTeammates ? opts.snapPad : 0.2);
  // Angular gate: the flat pad is ~4° at range but ~37°+ point-blank -
  // without a cone it attached to patients you weren't facing. Server
  // beamSweep gates identically (~30° acquire, ~45° latched hold).
  if (opts.includeTeammates) {
    const cx = eyePos.x - o.x, cy = eyePos.y + cap.centerOff - o.y, cz = eyePos.z - o.z;
    const fwd = cx * d.x + cy * d.y + cz * d.z;
    if (fwd <= 0 || fwd * fwd < opts.coneCos2 * (cx * cx + cy * cy + cz * cz)) {return null;}
  }
  const yLo = eyePos.y - cap.eye + cap.radius;
  const axisH = (cap.height - 2 * cap.radius); // yLo .. yLo+axisH
  const wx = o.x - eyePos.x;
  const wy = o.y - yLo;
  const wz = o.z - eyePos.z;
  const a = d.y;                        // axis dir is (0,1,0) → only y matters
  const b = wx * d.x + wy * d.y + wz * d.z; // w0·D (D normalized)
  const denom = a * a - 1;                 // -(Dx²+Dz²): 0 for a vertical ray
  // Unclamped line-line closest axis param, then clamp to the segment and
  // re-optimize the ray param for the clamped point.
  let s;
  if (denom < -1e-6) {s = (b * a - wy) / denom;}
  else {s = a > 0 ? 0 : axisH;}
  s = Math.min(Math.max(s, 0), axisH);
  let t = s * a - b;
  t = Math.min(Math.max(t, 0), hitT);
  s = Math.min(Math.max(t * a + wy, 0), axisH); // re-solve s for clamped t
  const px = o.x + d.x * t - eyePos.x;
  const py = o.y + d.y * t - (yLo + s);
  const pz = o.z + d.z * t - eyePos.z;
  const d2 = px * px + py * py + pz * pz;
  if (d2 >= capPad * capPad) {return null;}
  const entry = t - Math.sqrt(capPad * capPad - d2);
  return entry < hitT ? Math.max(entry, 0) : null;
}



