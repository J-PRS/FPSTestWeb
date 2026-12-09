import * as THREE from 'three';

import { classCapsule } from '../../../shared/botClasses.js';
import type { Targetable } from '../entities/balls.js';
import type { Terrain } from '../world/terrain.js';
import type { ProjectileConfig } from './types.js';
import * as sfx from '../core/sfx.js';
import { sweepTerrain, sweepBall, sweepPlayer, sweepObstacle, type SweepHost } from './sweep.js';
import { segSolidHit, type ColliderIndex } from '../../../shared/solidWorld.js';
import type { StructureCollider } from '../../../shared/ballSim.js';
import type { SweepObstacle } from './Projectile.js';
import { noteGhostClaim, paintCensus } from '../game/ghostClaim.js';

// Collision policy - the swept-contact rules (terrain bounce/fuse, wall
// hits, bolt interception, target hits + hit-record accounting). The
// segment math itself lives in sweep.ts; this file owns "what an impact
// does", split out of Projectile so the class stays lifecycle/mesh.

const _tNormal = new THREE.Vector3();

// Near-miss census - see note() call site for why. Buckets of how close
// non-connecting shells pass victim capsules: the distribution shape
// discriminates 'aim never threatens' from 'geometry diverged'.
export const sweepCensus = {
  sweeps: 0,
  hits: 0,
  under1: 0, under2: 0, under4: 0, under8: 0, over8: 0,
  note(gap: number): void {
    this.sweeps += 1;
    if (gap < 0) {this.hits += 1;} // counted pre-test: sweepPlayer may still reject - approximation ceiling
    else if (gap < 1) {this.under1 += 1;}
    else if (gap < 2) {this.under2 += 1;}
    else if (gap < 4) {this.under4 += 1;}
    else if (gap < 8) {this.under8 += 1;}
    else {this.over8 += 1;}
  },
  dump(): string {
    return `sweeps=${this.sweeps} hits=${this.hits} <1m=${this.under1} <2m=${this.under2} <4m=${this.under4} <8m=${this.under8} far=${this.over8}`;
  },
};
(window as unknown as { __sweepCensus: () => string }).__sweepCensus = (): string => sweepCensus.dump();

export interface CollideHost extends SweepHost {
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  lastDt: number;
  readonly config: ProjectileConfig;
  readonly shotOrigin: THREE.Vector3;
  readonly shotId: string | null;
  readonly hitPoint: THREE.Vector3;
  hitPointValid: boolean;
  hitX: number; hitY: number; hitZ: number; hitT: number;
  minHitDist: number;
  hitAccuracy: number;
  hitAge: number;
  hitDistance: number;
  hitBall: Targetable | null;
  hitPlayerId: string | null;
  hitBolt: SweepObstacle | null;
  /** Set by terrain/solid sweeps only - dome/obstacle pops must NOT
   *  plant an embed corpse floating mid-air (the air-stuck spear bug). */
  worldContact: boolean;
  bouncesTaken: number;
  readonly armed: boolean;
  readonly bodiesLive: boolean;
  readonly canBounce: boolean;
  sweepLocal: (() => THREE.Vector3 | null) | null;
  /** Shooter's team - team-filtered solids (shield gates) pass this
   *  shell through when it matches. null = teamless. */
  readonly shooterTeam: string | null;
  /** Local player's armor class - the sweep needs its capsule size. */
  localClass: (() => string | undefined) | null;
  solids(): readonly StructureCollider[];
  solidIdx(): ColliderIndex | null;
  dynSolids(): readonly StructureCollider[];
  hitAt(x: number, y: number, z: number, t: number): void;
  stickAt(p: THREE.Vector3, ball?: Targetable, playerId?: string,
          remotePlayers?: Map<string, THREE.Vector3>): void;
  clampFuse(sec: number): void;
  explode(): void;
  /** Pierce (config.pierce): bodies this shell already paid, plus the
   *  queue the impact pipeline drains through handlePlayerHit/
   *  handleBallHit after update - the skewer keeps flying. */
  pierced: Set<string | number>;
  pierceQueue: { playerId?: string; ball?: Targetable }[];
  /** Demo bounce checkpoint - records the post-bounce pos/vel edge so the
   *  replayed arc matches what actually flew (see Projectile.onDemoBounce). */
  onDemoBounce?: (pos: THREE.Vector3, vel: THREE.Vector3, normal: THREE.Vector3) => void;
}

export class ProjCollide {
  constructor(private h: CollideHost) {}

  // Runs all swept collision checks; returns true if the projectile hit
  // something and exploded (records hit target + accuracy data).
  checkCollisions(terrain: Terrain, balls?: Targetable[], remotePlayers?: Map<string, THREE.Vector3>, obstacles?: SweepObstacle[], playerClasses?: Map<string, string>, ballSweepPos?: Map<Targetable, THREE.Vector3>): boolean {
    const {h} = this;
    // Earliest-contact arbitration: a 50ms cell covers meters of flight -
    // the terrain sample can report a contact BEHIND a ball/player the
    // shell hit earlier in the same step (the 'tunneled through the ball'
    // complaint). Compute the terrain contact t, then let bodies win only
    // when their contact is earlier (sweep tMax gate).
    let terrHit = false;
    // Wire-driven shells SELF-BOUNCE: this mirror runs the same chord
    // surface + restitution the server does on the same 50ms cell grid,
    // so ricochets land within millimeters of authority and keyframes
    // only correct dynamic-environment noise (players, obstacles).
    // Present-time rendering, zero added latency - the never-self-bounce
    // pilot predated the keyframe safety net.
    if (sweepTerrain(h, terrain)) {
      terrHit = true;
      const len = h.pos.distanceTo(h.prevPos) || 1e-6;
      h.tMax = Math.max(0, Math.min(1, h.hitPoint.distanceTo(h.prevPos) / len));
    } else {h.tMax = 1;}
    if (this.resolveSolids()) {return true;}
    // Obstacles (turret bolts) before targets: an interception is the
    // earliest contact worth reporting - the blast usually takes the
    // enemy anyway, and the cookoff is the interesting outcome.
    // passThroughTargets shells (MRV carrier) phase through bodies - a
    // contact pop would turn a timed airburst into a fast mortar. Bolts
    // and fields still intercept: shooting it down stays counterplay.
    if (h.config.passThroughTargets) {return this.checkObstacles(obstacles);}
    // Unarmed shells (mortar pre-armTime) phase through bodies - a
    // point-blank pop is exactly what the arming fuse exists to deny.
    // (GL excepted: bodiesLive=0 - it pops bodies while still bouncing
    // off dirt.) Bolts and shield domes still intercept: shooting it
    // down is counterplay, and a dome shouldn't let a dud inside.
    if (!h.bodiesLive) {return this.checkObstacles(obstacles) || (terrHit && this.applyTerrain(terrain));}
    if (this.checkObstacles(obstacles) || this.checkBalls(balls, ballSweepPos) || this.checkPlayers(remotePlayers, playerClasses, terrain)) {return true;}
    return terrHit && this.applyTerrain(terrain);
  }

  /** Map structures - walls stop shells like terrain does; without
   *  this a mortar splashes the generator room straight through the
   *  roof. Static and dynamic solids race by segment t. */
  private resolveSolids(): boolean {
    const {h} = this;
    const solids = h.solids();
    const dyn = h.dynSolids();
    if (solids.length === 0 && dyn.length === 0) {return false;}
    const sh = solids.length > 0 ? segSolidHit(h.prevPos, h.pos, solids, h.solidIdx() ?? undefined, h.shooterTeam ?? undefined) : null;
    const dh = dyn.length > 0 ? segSolidHit(h.prevPos, h.pos, dyn, undefined, h.shooterTeam ?? undefined) : null;
    const hit = dh && (!sh || dh.t < sh.t) ? dh : sh;
    if (!hit || hit.t > (h.tMax ?? 1)) {return false;}
    h.hitAt(hit.x, hit.y, hit.z, hit.t);
    h.worldContact = true;
    if (h.config.sticks) {
      h.stickAt(h.hitPoint);
      return true;
    }
    h.explode();
    return true;
  }

  private applyTerrain(terrain: Terrain): boolean {
    const {h} = this;
    if (h.canBounce && this.bounceOffTerrain(terrain)) {return false;}
    h.worldContact = true;
    if (h.config.sticks) {
      h.stickAt(h.hitPoint);
      return true;
    }
    h.explode();
    return true;
  }

  private checkObstacles(obstacles?: SweepObstacle[]): boolean {
    const {h} = this;
    if (!obstacles) {return false;}
    let best: SweepObstacle | null = null, bestT = Infinity;
    for (const o of obstacles) {
      // Filtered obstacles (shield domes) decide per-shell; unfiltered
      // ones (turret bolts) never intercept hitscan slugs - the guard
      // moved per-obstacle so a field still eats those.
      if (o.blocks ? !o.blocks(h as never) : h.config.noExplosion) {continue;}
      if (sweepObstacle(h, o) && h.hitT < bestT) { best = o; bestT = h.hitT; }
    }
    if (!best) {return false;}
    // Re-run the winning sweep so hitPoint/hitT describe ITS contact, not
    // a later bolt's - hitAt was overwritten by each tested obstacle.
    sweepObstacle(h, best);
    best.onBlocked?.(h as never);
    // Only a real turret bolt may cook off - obstacles that own their
    // hit story (onBlocked: domes, crystal hulls) must not read as a
    // shootable bolt or the kill fires a phantom directHit mega blast.
    if (best.onBlocked === undefined) {h.hitBolt = best;}
    if (h.config.sticks) {
      // Shot down mid-flight - cook off on the spot, the bolt eats the pop.
      h.explode();
      return true;
    }
    h.explode();
    return true;
  }

  // Reflect velocity off the heightfield normal at hitPoint. Returns false
  // when the impact was too weak to bounce - caller should treat it as a
  // detonation instead of letting the shell sink or jitter in place.
  bounceOffTerrain(terrain: Terrain): boolean {
    const {h} = this;
    h.bouncesTaken += 1;
    if (h.config.maxBounces !== undefined && h.bouncesTaken > h.config.maxBounces) {
      return false; // out of bounces - treat as impact
    }
    // Lodge: first dirt contact plants the shell (stuck path) - only the
    // clamped fuse ends it. Mirrors the server's lodgeBounce attach.
    if (h.config.lodgeBounce !== undefined && h.bouncesTaken === 1) {
      h.stickAt(h.hitPoint);
      h.clampFuse(h.config.lodgeBounce);
      return true;
    }
    const e = 0.5;
    // Sample the normal at the SEGMENT-END pos (where the server's
    // bounceOffField reads hmNormal(p.pos)), not at the mid-segment
    // contact - on curved ground these normals differ, and a bounced
    // arc diverges from authority every skip after it.
    const {x} = h.pos, {z} = h.pos;
    _tNormal.set(
      -(terrain.getHeight(x + e, z) - terrain.getHeight(x - e, z)) / (2 * e),
      1,
      -(terrain.getHeight(x, z + e) - terrain.getHeight(x, z - e)) / (2 * e)
    ).normalize();

    const vn = h.vel.dot(_tNormal);
    // Server depenetration (bounceOffField): keep the segment-end x/z,
    // snap y to field+radius - a hitPoint+normal-offset reposition made
    // every post-bounce arc start from a different point than authority.
    const depenetrate = h.config.bodyRadius + 0.05;
    // Grazing/resting contact: armed shells detonate; unarmed (mortar
    // pre-arm) shells bleed off the normal component and slide until the
    // fuse arms them - the T2 mortar bounces off dirt before it can pop.
    if (vn >= -2) {return this.grazeSlide(terrain, vn, depenetrate);}
    h.vel.addScaledVector(_tNormal, -(1 + (h.config.bounceRestitution ?? 0.5)) * vn);
    if (h.config.firstBounceVelScale !== undefined && h.bouncesTaken === 1) {
      h.vel.multiplyScalar(h.config.firstBounceVelScale);
    }
    const fr = h.config.bounceFriction ?? 0.7;
    h.vel.x *= fr;
    h.vel.z *= fr;
    // Sit just above the surface so the next sweep doesn't immediately retrigger
    h.pos.y = terrain.getHeight(h.pos.x, h.pos.z) + depenetrate;
    h.prevPos.copy(h.pos);
    if (h.config.bounceSfx) {
      // Harder hits ping louder; weak grazes stay quiet - sells mass.
      const gain = Math.min(1, -vn / 40);
      sfx.at(h.pos, `ricochet${1 + Math.floor(Math.random() * 3)}`, gain, 1, h.vel);
    }
    if (h.config.fuseAfterBounce !== undefined) {h.clampFuse(h.config.fuseAfterBounce);}
    h.onDemoBounce?.(h.pos, h.vel, _tNormal);
    return true;
  }

  /** Grazing/resting contact: armed shells detonate (false - treat as
   *  impact); unarmed (mortar pre-arm) shells bleed off the normal
   *  component and slide until the fuse arms them - the T2 mortar
   *  bounces off dirt before it can pop. */
  private grazeSlide(terrain: Terrain, vn: number, depenetrate: number): boolean {
    const {h} = this;
    if (h.armed) {return false;}
    h.vel.addScaledVector(_tNormal, -vn);
    if (h.config.firstBounceVelScale !== undefined && h.bouncesTaken === 1) {
      h.vel.multiplyScalar(h.config.firstBounceVelScale);
    }
    h.pos.y = terrain.getHeight(h.pos.x, h.pos.z) + depenetrate;
    h.prevPos.copy(h.pos);
    if (h.config.bounceSfx) {sfx.at(h.pos, h.config.bounceSfx, 0.5, 1.4, h.vel);}
    if (h.config.fuseAfterBounce !== undefined) {h.clampFuse(h.config.fuseAfterBounce);}
    h.onDemoBounce?.(h.pos, h.vel, _tNormal);
    return true;
  }

  private checkBalls(balls?: Targetable[], ballSweepPos?: Map<Targetable, THREE.Vector3>): boolean {
    const {h} = this;
    if (!balls) {return false;}
    for (const ball of balls) {
      if (ball.dead) {continue;}
      if (sweepBall(h, ball, ballSweepPos?.get(ball))) {
        this.recordHit(h.minHitDist - ball.radius);
        // Pierce: pay the body and fly on - a skewered ball can't
        // re-pay next tick inside its own radius.
        if (h.config.pierce) {
          if (h.pierced.has(ball.id)) {continue;}
          h.pierced.add(ball.id);
          h.pierceQueue.push({ ball });
          continue;
        }
        h.hitBall = ball;
        if (h.config.sticks) {
          // Glued to a live victim - it rides the target at the contact
          // offset until the fuse pops it on top of them.
          h.stickAt(h.hitPoint, ball);
          return true;
        }
        h.explode();
        return true;
      }
    }
    return false;
  }

  private checkPlayers(remotePlayers?: Map<string, THREE.Vector3>, playerClasses?: Map<string, string>, terrain?: Terrain): boolean {
    const {h} = this;
    if (this.checkLocalPlayer(remotePlayers, terrain)) {return true;}
    if (!remotePlayers) {return false;}
    for (const [playerId, playerPos] of remotePlayers) {
      // Near-miss census: the paint lane's silence is unmeasurable without
      // knowing how close shells ever GET. Center-to-shell distance minus
      // the connect envelope - negative would have been a hit. Cheap
      // point-sample (not swept) - enough to tell 'never within 5m' from
      // 'shaves past constantly'.
      const cap = classCapsule(playerClasses?.get(playerId));
      const cdx = h.pos.x - playerPos.x;
      const cdy = h.pos.y - (playerPos.y + cap.centerOff);
      const cdz = h.pos.z - playerPos.z;
      const gap = Math.sqrt(cdx * cdx + cdy * cdy + cdz * cdz) - cap.radius - h.config.bodyRadius;
      sweepCensus.note(gap);
      if (sweepPlayer(h, playerPos, playerId, playerClasses?.get(playerId), terrain)) {
        this.recordHit(h.minHitDist - classCapsule(playerClasses?.get(playerId)).radius);
        // Pierce: queue the hit for the impact pipeline and keep flying -
        // the skewer only stops for terrain, walls, and domes.
        if (h.config.pierce) {
          if (h.pierced.has(playerId)) {continue;}
          h.pierced.add(playerId);
          h.pierceQueue.push({ playerId });
          // Same contract as the terminal hit below - a pierced victim
          // was still predicted; last stamper wins the single slot.
          noteGhostClaim(playerId, playerPos.x, playerPos.y - classCapsule(playerClasses?.get(playerId)).eye, playerPos.z, h.directHit, h.shotId ?? undefined);
          if ((h as { shooterId?: string }).shooterId) {paintCensus.ownShellPaints += 1;}
          continue;
        }
        h.hitPlayerId = playerId;
        // Stamp the swept ghost spot - the uplink re-reports it for the
        // shell's adjudication window (see ghostClaim.ts contract).
        // playerPos.y is eye height; the report contract wants feet.
        noteGhostClaim(playerId, playerPos.x, playerPos.y - classCapsule(playerClasses?.get(playerId)).eye, playerPos.z, h.directHit, h.shotId ?? undefined);
        if ((h as { shooterId?: string }).shooterId) {paintCensus.ownShellPaints += 1;}
        if (h.config.sticks) {
          h.stickAt(h.hitPoint, undefined, playerId, remotePlayers);
          return true;
        }
        h.explode();
        return true;
      }
    }
    return false;
  }

  /** Sweep the local body - prediction feels the hit even when the
   *  server is the one counting it. Pierce pays once and flies on. */
  private checkLocalPlayer(remotePlayers?: Map<string, THREE.Vector3>, terrain?: Terrain): boolean {
    const {h} = this;
    if (!h.sweepLocal) {return false;}
    const lp = h.sweepLocal();
    if (!lp || !sweepPlayer(h, lp, 'local', h.localClass?.(), terrain)) {return false;}
    this.recordHit(h.minHitDist - classCapsule(h.localClass?.()).radius);
    if (h.config.pierce) {
      // Pay the local body once, keep flying.
      if (!h.pierced.has('local')) {h.pierced.add('local'); h.pierceQueue.push({ playerId: 'local' });}
      return false;
    }
    h.hitPlayerId = 'local';
    if (h.config.sticks) {
      h.stickAt(h.hitPoint, undefined, 'local', remotePlayers);
      return true;
    }
    h.explode();
    return true;
  }

  private recordHit(minDist: number): void {
    const {h} = this;
    h.hitAccuracy = Math.max(0, minDist);
    h.hitAge = h.age - h.lastDt * (1 - h.hitT);
    const dx = h.hitX - h.shotOrigin.x;
    const dy = h.hitY - h.shotOrigin.y;
    const dz = h.hitZ - h.shotOrigin.z;
    h.hitDistance = Math.hypot(dx, dy, dz);
  }
}
