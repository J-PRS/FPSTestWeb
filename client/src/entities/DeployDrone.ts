import * as THREE from 'three';
import { nextTargetId } from './targetIds.js';
import { getGlowTexture } from '../effects/glowTexture.js';
import { tickUnfold, unfoldDone, healDeploy, damageDeploy } from './deployBody.js';
import type { Terrain } from '../world/terrain.js';
import { DEPLOY_ITEMS } from '../../../shared/deployItems.js';
import { makePartPool, takeSlot, releaseSlot, type PartPool } from './deployPool.js';

// Player-deployable escort drone - hovers above/behind the owner's head and
// plinks nearby enemies with the same mini-rocket plumbing the sentry uses.
// Slower + weaker than the sentry: it trades kill power for following you.
// It's a dep: candidate like every deployable - enemies can target and
// kill it, so it buys uptime, not immunity.

const RANGE = DEPLOY_ITEMS.drone.range!;           // acquire envelope
const FIRE_INTERVAL = DEPLOY_ITEMS.drone.fireInterval!;  // deliberately weaker than the sentry's 1.25s
const HOVER_UP = DEPLOY_ITEMS.drone.hoverUp!;       // anchor height above the owner's head
const HOVER_BACK = 0.9;     // slight back-offset - keeps it out of the crosshair
const SPRING = 14;          // anchor pull strength - lag is emergent, not faked
const DAMP = 5.5;           // velocity damping - settles without orbit-jitter
const CLEARANCE = 1.1;      // min height above terrain

const _metal = new THREE.MeshLambertMaterial({ color: 0x4A_55_60 });
const _dark = new THREE.MeshLambertMaterial({ color: 0x23_28_2E });
const _glow = new THREE.MeshBasicMaterial({ color: 0x88_DD_FF });
const _geoHull = new THREE.SphereGeometry(0.3, 10, 6);
const _geoRotor = new THREE.CylinderGeometry(0.34, 0.34, 0.03, 8);
const _geoPod = new THREE.CylinderGeometry(0.07, 0.09, 0.5, 6);
const _geoEye = new THREE.SphereGeometry(0.07, 6, 5);

const POOL_CAP = 128;
interface DronePool { hull: PartPool; rotor: PartPool; pod: PartPool; eye: PartPool; }
let _pool: DronePool | null = null;
function poolFor(scene: THREE.Scene): DronePool {
  if (!_pool) {
    _pool = {
      hull: makePartPool(scene, _geoHull, _metal, POOL_CAP),
      rotor: makePartPool(scene, _geoRotor, _dark, POOL_CAP),
      pod: makePartPool(scene, _geoPod, _dark, POOL_CAP),
      eye: makePartPool(scene, _geoEye, _glow, POOL_CAP),
    };
  }
  return _pool;
}
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _rx90 = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0));
const _qI = new THREE.Quaternion();
const _rq = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

const _aim = new THREE.Vector3();
const _acc = new THREE.Vector3();
const _anchor = new THREE.Vector3();

export class DeployDrone {
  readonly id: number;
  /** Species-candidate id - what a creature's threat table commits to. */
  readonly candId: string;
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3(); // free-flying - knockback matters
  readonly radius = 0.4;
  dead = false;
  health = 50;
  maxHealth = 50;
  armor = 0;

  readonly group = new THREE.Group();
  private rotorSpin = 0;
  private slot = -1;
  private flash: THREE.Sprite;
  private flashT = 0;
  private fireCd = 1 + Math.random() * 0.4;
  private terrain: Terrain;
  unfoldT = 0;

  constructor(scene: THREE.Scene, terrain: Terrain, pos: THREE.Vector3) {
    this.id = nextTargetId();
    this.candId = `dep:${this.id}`;
    this.terrain = terrain;
    this.pos.copy(pos);

    this.slot = takeSlot(poolFor(scene).hull);

    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({
      map: getGlowTexture(), color: 0x88_DD_FF, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.flash.scale.setScalar(0.5);
    this.flash.position.y = -0.3;
    this.group.add(this.flash);

    this.group.position.copy(this.pos);
    scene.add(this.group);
    this.syncMatrices();
  }

  private syncMatrices(): void {
    if (this.slot < 0 || !_pool) {return;}
    const pool = _pool;
    const i = this.slot;
    const g = _m.compose(this.group.position, this.group.quaternion, this.group.scale);
    pool.hull.mesh.setMatrixAt(i, _m2.compose(_p.set(0, 0, 0), _qI, _s.set(1.25, 0.55, 1.25)).premultiply(g));
    pool.hull.mesh.instanceMatrix.needsUpdate = true;
    _rq.setFromAxisAngle(_up, this.rotorSpin);
    pool.rotor.mesh.setMatrixAt(i, _m2.compose(_p.set(0, 0.16, 0), _rq, _s.set(1, 1, 1)).premultiply(g));
    pool.rotor.mesh.instanceMatrix.needsUpdate = true;
    pool.pod.mesh.setMatrixAt(i, _m2.compose(_p.set(0, -0.08, 0.2), _rx90, _s.set(1, 1, 1)).premultiply(g));
    pool.pod.mesh.instanceMatrix.needsUpdate = true;
    pool.eye.mesh.setMatrixAt(i, _m2.makeTranslation(0, -0.02, 0.3).premultiply(g));
    pool.eye.mesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * Follow + shoot. Anchor hovers above/behind the owner's head; the
   * spring gives the natural trail-behind lag. Returns {muzzle, target}
   * on the firing beat - caller owns the rocket.
   */
  update(dt: number, ownerPos: THREE.Vector3, ownerYaw: number,
         enemies: { pos: THREE.Vector3; vel: THREE.Vector3; alive: boolean }[]):
      { muzzle: THREE.Vector3; target: { pos: THREE.Vector3; vel: THREE.Vector3; alive: boolean } } | null {
    if (this.dead) {return null;}
    if (this.unfoldT < 1) { this.tickUnfold(dt); return null; }
    this.flashT -= dt;
    this.flash.material.opacity = Math.max(0, this.flashT / 0.09);
    this.flash.visible = this.flashT > 0; // opacity-0 sprites still cost a draw call
    this.rotorSpin += dt * 30;

    // Anchor: above the head, biased slightly back - out of view, close
    // enough to read as YOURS. The spring does the "lags behind" part.
    _anchor.set(
      ownerPos.x - Math.sin(ownerYaw) * HOVER_BACK,
      ownerPos.y + HOVER_UP,
      ownerPos.z - Math.cos(ownerYaw) * HOVER_BACK,
    );
    _acc.copy(_anchor).sub(this.pos).multiplyScalar(SPRING);
    _acc.addScaledVector(this.vel, -DAMP);
    this.vel.addScaledVector(_acc, dt);
    this.pos.addScaledVector(this.vel, dt);

    const floor = this.terrain.getHeight(this.pos.x, this.pos.z) + CLEARANCE;
    if (this.pos.y < floor) {
      this.pos.y = floor;
      if (this.vel.y < 0) {this.vel.y = 0;}
    }

    // Lean into motion - a hover body that doesn't bank reads as a sprite.
    this.group.position.copy(this.pos);
    const lean = THREE.MathUtils.clamp(this.vel.length() * 0.03, 0, 0.45);
    // Speed gate BEFORE normalize - after it the length is always 1 (or
    // NaN on a zero vector) and the guard never fires, so a near-hovering
    // drone yaw-jitters on noise. (Was the dead check `_aim.lengthSq()`.)
    if (this.vel.lengthSq() > 0.01) {
      _aim.copy(this.vel).normalize();
      this.group.rotation.set(0, Math.atan2(_aim.x, _aim.z), 0);
      this.group.rotateX(lean);
    }

    let best: (typeof enemies)[0] | null = null;
    let bestD2 = RANGE * RANGE;
    for (const e of enemies) {
      if (!e.alive) {continue;}
      const d2 = this.pos.distanceToSquared(e.pos);
      if (d2 < bestD2) { bestD2 = d2; best = e; }
    }

    this.fireCd -= dt;
    this.syncMatrices();
    if (!best || this.fireCd > 0) {return null;}
    this.fireCd = FIRE_INTERVAL;
    this.flashT = 0.09;
    const muzzle = this.pos.clone();
    muzzle.y -= 0.25; // underslung tube
    return { muzzle, target: best };
  }

  tickUnfold(dt: number): void {
    tickUnfold(this, dt);
    this.syncMatrices();
  }

  unfoldDone(): void {
    unfoldDone(this);
  }

  heal(n: number): void {
    healDeploy(this, n);
  }

  takeDamage(dmg: number): void {
    damageDeploy(this, dmg);
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    if (_pool) {
      releaseSlot(_pool.hull, this.slot);
      releaseSlot(_pool.rotor, this.slot);
      releaseSlot(_pool.pod, this.slot);
      releaseSlot(_pool.eye, this.slot);
      this.slot = -1;
    }
    this.flash.material.dispose(); // per-instance SpriteMaterial
  }
}
