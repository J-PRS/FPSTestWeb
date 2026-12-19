import * as THREE from 'three';
import { GRAVITY } from '../core/config.js';
import type { Terrain } from '../world/terrain.js';
import { allocSlots, freeSlots, getSwarm, getShadows } from './swarms.js';
import { turretterParts } from './Turretter.js';
import { TerrainFoot } from '../effects/terrainFoot.js';
import { DEPLOY_ITEMS } from '../../../shared/deployItems.js';

const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _UP = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _root = new THREE.Matrix4();
const _head = new THREE.Matrix4();
const _local = new THREE.Matrix4();
const _world = new THREE.Matrix4();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const FOOT_RIM = 1.28;
const DOME_R = 0x4A / 255, DOME_G = 0x5F / 255, DOME_B = 0x73 / 255;
const HULL_R = 0x4A / 255, HULL_G = 0x55 / 255, HULL_B = 0x60 / 255;
const PART_BASE = 0, PART_DOME = 1, PART_BARREL = 2, PART_EYE = 3;
const TURRET_DEPRESS = -0.09;

/**
 * Hopper - the friendly deployable port of the Turretter creature. The
 * SERVER owns the brain (follow-the-owner hops, enemy targeting, bolt
 * solves); this entity is the visual body driven by wire events:
 *   hopperHop  → enter the ballistic arc, integrate locally (same
 *                heightfield + gravity both sides, so the landing matches)
 *   hopperLand → snap to the server's truth and re-seat
 *   hopperShot → handled in remoteDeployables (replica bolt, like mortar)
 * Visuals are the Turretter's verbatim: same swarm parts, same TerrainFoot,
 * same two-state read - dome glows hot mid-hop ("shoot me now"), planted
 * reads armored. The mid-air triple/planted-half damage model lives
 * server-side where damage is authoritative.
 */
export class Hopper {
  pos: THREE.Vector3;
  vel = new THREE.Vector3();
  planted = true;
  health: number;
  armor = 0;
  readonly maxHealth: number;
  readonly radius: number;
  capsuleTop = 1.8;

  /** Pod-flight shim: the throw path tumbles/positions a scene group per
   *  kind. The hopper renders through the swarm instead - pos.copy writes
   *  ARE the visual move - so the group is an inert write target only.
   *  tickUnfold doubles as the in-flight render driver (the swarm
   *  instances only update here until adoption hands over to update()). */
  readonly group: THREE.Group = new THREE.Group();
  /** Local-brain mode (offline/local plant): the shared brain integrates
   *  ballistics and aims externally - update() only renders. Wire-driven
   *  replicas leave this false and integrate locally off hopperHop. */
  brainDriven = false;
  brainAir = false; // mirror of the brain's air state for rendering

  dead = false;
  readonly candId: string;
  private static nextCand = 0;

  /** Wire-aim hold: hopperShot carries the firing solution, so the head
   *  wears the bolt bearing - the cosmetic foe-scan (which lacks remote
   *  players online) must not overwrite it between shots. */
  private aimHoldUntil = 0;
  swarmSlot = -1;
  shadowSlot = -1;
  rootQuat = new THREE.Quaternion();
  private headYaw = 0;
  private headPitch = 0;
  private flashTimer = 0;
  private lastHp: number;
  meshYOffset = 0;
  private foot: TerrainFoot | null = null;
  private terrain: Terrain;
  private muzzleWorld = new THREE.Vector3();
  private unfolded = false;

  constructor(scene: THREE.Scene, terrain: Terrain, pos: THREE.Vector3) {
    this.terrain = terrain;
    this.maxHealth = DEPLOY_ITEMS.hopper.hp;
    this.health = this.maxHealth;
    this.lastHp = this.health;
    this.radius = DEPLOY_ITEMS.hopper.bodyR;
    this.pos = pos.clone();
    this.pos.y = terrain.getHeight(pos.x, pos.z) + this.radius * 0.5;
    Hopper.nextCand += 1;
    this.candId = `hop:${Hopper.nextCand}`;
    if (allocSlots('hopper', this)) {
      this.foot = new TerrainFoot(scene, FOOT_RIM);
      this.seat();
    }
  }

  /** Damage model verbatim: planted = armored (half), airborne = triple
   *  (the airshot window). Offline authority only - online the server
   *  applies the same multipliers and hp ticks down the wire. */
  takeDamage(damage: number): boolean {
    this.health -= damage * (this.planted ? 0.5 : 3);
    this.flashTimer = 0.12;
    if (this.health <= 0) { this.dead = true; return true; }
    return false;
  }

  /** Server launched a hop - adopt the exact launch state and integrate. */
  hopFrom(pos: { x: number; y: number; z: number }, vel: { x: number; y: number; z: number }): void {
    this.pos.set(pos.x, pos.y, pos.z);
    this.vel.set(vel.x, vel.y, vel.z);
    this.planted = false;
    this.meshYOffset = 0;
    this.rootQuat.identity();
    if (this.foot) {this.foot.mesh.visible = false;}
  }

  /** Server landed - snap to truth, re-seat on the slope. */
  landAt(pos: { x: number; y: number; z: number }): void {
    this.pos.set(pos.x, pos.y, pos.z);
    this.vel.set(0, 0, 0);
    this.planted = true;
    this.seat();
  }

  /** Terrain seating - visual port of turretBallistics.seat: tilt to the
   *  ground normal, burrow the base rim, weld the foot wall. Public: the
   *  constructor seats at the pod's THROW position (mid-air spawn), so
   *  adoption must re-seat at the real plant site - the initial plant
   *  otherwise wears the throw-point tilt/burrow/foot forever. */
  seat(): void {
    const n = this.terrain.getNormal(this.pos.x, this.pos.z);
    _v.set(0, 1, 0);
    this.rootQuat.setFromUnitVectors(_v, n);
    const gy = this.terrain.getHeight(this.pos.x, this.pos.z);
    // Verbatim port of balSeat: re-snap pos to center height. The pod
    // adoption path overwrites pos with the pod's TOUCHDOWN point (ground
    // level), so without this snap the adopted hopper's logical position
    // sits ~radius/2 too low - brain ballistics/hop solves run off a
    // sunken origin until the first hop landing corrects it.
    this.pos.y = gy + this.radius * 0.5;
    const baseBottomWorldY = gy - 0.18;
    this.meshYOffset = baseBottomWorldY - this.pos.y;
    if (this.foot) {
      this.foot.conform(this.pos.x, this.pos.z, this.pos.y + this.meshYOffset, this.terrain, this.rootQuat);
      this.foot.mesh.visible = true;
    }
  }

  unfoldDone(): void { this.unfolded = true; }

  /** In-flight render driver - the pod path calls this per frame while
   *  the hopper tumbles through the air pre-landing. */
  tickUnfold(dt: number): void {
    _q.setFromEuler(_e.set(dt * 4, 0, dt * 1.4));
    this.rootQuat.premultiply(_q);
    this.writeInstances();
  }

  /** Brain sync: the shared brain owns ballistics/state in local-brain
   *  mode - copy its truth onto the visual body each frame. */
  syncFromBrain(air: boolean, vx: number, vy: number, vz: number): void {
    this.brainAir = air;
    this.planted = !air;
    this.vel.set(vx, vy, vz);
    if (!air) {
      // Landing/seat transitions arrive through landAt/hopFrom in wire
      // mode; in brain mode the brain mutates pos directly, so re-seat
      // visuals on the air->planted edge here.
      if (!this._wasPlanted) {this.seat();}
    } else if (this.foot) {
      this.foot.mesh.visible = false;
      this.meshYOffset = 0;
    }
    this._wasPlanted = !air;
  }
  private _wasPlanted = true;

  update(dt: number, foes?: { pos: THREE.Vector3; alive: boolean }[]): void {
    if (!this.unfolded) {this.unfolded = true;}
    // Damage flash - hp drops arrive via applyDeployHp on the vitals bag.
    if (this.health < this.lastHp) {this.flashTimer = 0.12;}
    this.lastHp = this.health;
    if (this.flashTimer > 0) {this.flashTimer -= dt;}

    if (!this.planted) {
      if (!this.brainDriven) {
        // Ballistic integration - the same heightfield + gravity the server
        // uses, so the local landing matches; hopperLand heals any drift.
        this.vel.y += GRAVITY * dt;
        this.pos.addScaledVector(this.vel, dt);
      }
      _q.setFromEuler(_e.set(dt * 2.2, 0, dt * 1.4));
      this.rootQuat.premultiply(_q);
      if (!this.brainDriven) {
        const gy = this.terrain.getHeight(this.pos.x, this.pos.z);
        if (this.pos.y - this.radius * 0.5 <= gy) {
          this.pos.y = gy + this.radius * 0.5;
          this.vel.set(0, 0, 0);
          this.planted = true;
          this.seat();
        }
      }
    } else if (foes && performance.now() > this.aimHoldUntil) {
      // Cosmetic head aim - the server picks the real target; the head
      // just tracks the nearest live foe so the body reads alert.
      let best: { pos: THREE.Vector3 } | null = null;
      let bestD2 = DEPLOY_ITEMS.hopper.range! * DEPLOY_ITEMS.hopper.range!;
      for (const f of foes) {
        if (!f.alive) {continue;}
        const d2 = this.pos.distanceToSquared(f.pos);
        if (d2 < bestD2) { bestD2 = d2; best = f; }
      }
      if (best) {
        _dir.set(best.pos.x - this.pos.x, best.pos.y - this.pos.y, best.pos.z - this.pos.z);
        _q2.copy(this.rootQuat).invert();
        _dir.applyQuaternion(_q2);
        this.headYaw = Math.atan2(_dir.x, _dir.z);
        const hd = Math.hypot(_dir.x, _dir.z);
        this.headPitch = Math.max(-Math.PI / 2, Math.min(TURRET_DEPRESS, -Math.atan2(_dir.y, hd)));
      }
    }

    this.writeInstances();
    getShadows()?.set(this, this.pos, this.radius * 1.15, 0.4);
  }

  /** Instance composition ported verbatim from Turretter.writeInstances -
   *  same gimbal math, same muzzle, same hot-dome color logic. */
  private writeInstances(): void {
    const swarm = getSwarm('hopper');
    if (!swarm || this.swarmSlot < 0) {return;}
    const slot = this.swarmSlot;

    _p.set(this.pos.x, this.pos.y + this.meshYOffset, this.pos.z);
    _root.compose(_p, this.rootQuat, _s.setScalar(1));

    _q.setFromEuler(_e.set(this.headPitch, this.headYaw, 0, 'YXZ'));
    _local.compose(_v.set(0, 0.85, 0), _q, _s.setScalar(1));
    _head.multiplyMatrices(_root, _local);

    _local.compose(_v.set(0, 0.4, 0), _q.identity(), _s.setScalar(1));
    _world.multiplyMatrices(_root, _local);
    swarm.setMatrix(PART_BASE, slot, _world);
    swarm.setMatrix(PART_DOME, slot, _head);
    _local.compose(_v.set(0, 0.2, 0), _q.identity(), _s.setScalar(1));
    _world.multiplyMatrices(_head, _local);
    swarm.setMatrix(PART_BARREL, slot, _world);
    _local.compose(_v.set(0, 0.3, 0.6), _q.identity(), _s.setScalar(1));
    _world.multiplyMatrices(_head, _local);
    swarm.setMatrix(PART_EYE, slot, _world);

    _local.compose(_v.set(0, 0.2, 1.28), _q.identity(), _s.setScalar(1));
    _world.multiplyMatrices(_head, _local);
    this.muzzleWorld.setFromMatrixPosition(_world);

    swarm.setColor(PART_BASE, slot, HULL_R, HULL_G, HULL_B);
    swarm.setColor(PART_BARREL, slot, HULL_R, HULL_G, HULL_B);
    const flash = this.flashTimer > 0;
    const hot = !this.planted;
    let domeR = DOME_R, domeG = DOME_G, domeB = DOME_B;
    if (flash) {domeR = 4; domeG = 4; domeB = 4;}
    else if (hot) {domeR *= 3; domeG *= 2;}
    swarm.setColor(PART_DOME, slot, domeR, domeG, domeB);
    swarm.setColor(PART_EYE, slot,
      hot ? 2 : 1, hot ? 1 : 0.53, hot ? 0.4 : 0.19);
  }

  /** Muzzle position for bolt replicas - the barrel tip in world space. */
  muzzle(out: THREE.Vector3): THREE.Vector3 { return out.copy(this.muzzleWorld); }

  /** Server fired - wear the bolt bearing. vel is the wire launch velocity
   *  in world space; the head gimbal lives in the tilted root frame, same
   *  transform the cosmetic scan uses. */
  aimAlong(vx: number, vy: number, vz: number): void {
    _dir.set(vx, vy, vz);
    _q2.copy(this.rootQuat).invert();
    _dir.applyQuaternion(_q2);
    this.headYaw = Math.atan2(_dir.x, _dir.z);
    const hd = Math.hypot(_dir.x, _dir.z);
    this.headPitch = Math.max(-Math.PI / 2, Math.min(TURRET_DEPRESS, -Math.atan2(_dir.y, hd)));
    this.aimHoldUntil = performance.now() + 3000;
  }

  dispose(_scene: THREE.Scene): void {
    this.dead = true;
    freeSlots('hopper', this);
    this.foot?.dispose();
  }
}

/** Swarm spec hook - the hopper wears the Turretter's parts verbatim. */
export { turretterParts as hopperParts };
