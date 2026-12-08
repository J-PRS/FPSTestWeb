// Deployable playback lane - targetType >= TARGETTYPE_DEPLOY_BASE replays
// as static kind-tinted proxies. Deployables don't move, so the proxy is
// a box that only changes state (down = dimmed, gone = disposed + boom
// for mines); shots are already handled as projectile Fired events.

import * as THREE from 'three';
import {type TargetEvent, TargetEventType, TARGETTYPE_DEPLOY_BASE} from './types.js';
import { Explosion } from '../effects/explosion.js';
import * as sfxExplosions from '../core/sfx/explosions.js';
import type { PlaybackWorld } from './playbackReconstruction.js';
import { fastForward } from './playbackFF.js';
import { GRAVITY } from '../../../shared/movement.js';

// kindIdx (DEMO_DEPLOY_KINDS order) -> proxy look. Persisted in files - 
// append-only. t = half-extent of the proxy box.
const KIND_SPECS: Record<number, { color: number; w: number; h: number }> = {
  0: { color: 0x55_5F_77, w: 0.85, h: 1.5 },  // turret
  1: { color: 0x66_44_22, w: 0.35, h: 0.25 }, // mine
  2: { color: 0x44_77_AA, w: 0.8, h: 0.4 },  // station
  3: { color: 0xAA_AA_44, w: 0.4, h: 0.4 },  // drone
  4: { color: 0x66_CC_FF, w: 1.2, h: 1.6 },  // shield
  5: { color: 0xFF_CC_33, w: 0.3, h: 0.3 },  // nugget
  6: { color: 0x33_FF_CC, w: 0.3, h: 1.4 },  // beacon
  7: { color: 0xCC_77_33, w: 1, h: 1.4 },  // generator
  8: { color: 0x88_99_BB, w: 0.6, h: 1.8 },  // sensor
  9: { color: 0x66_77_99, w: 0.7, h: 1.5 },  // sentry
};

const geoByKind = new Map<number, THREE.BoxGeometry>();

export class PlaybackDeployable {
  readonly mesh: THREE.Mesh;
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly kindIdx: number;
  dead = false;
  private readonly baseColor: THREE.Color;
  private readonly mat: THREE.MeshLambertMaterial;

  constructor(scene: THREE.Scene, kindIdx: number, pos: THREE.Vector3) {
    const spec = KIND_SPECS[kindIdx] ?? KIND_SPECS[0]!;
    let geo = geoByKind.get(kindIdx);
    if (!geo) {
      geo = new THREE.BoxGeometry(spec.w * 2, spec.h * 2, spec.w * 2);
      geoByKind.set(kindIdx, geo);
    }
    this.baseColor = new THREE.Color(spec.color);
    // Down/up dims the material - per-instance so one downed turret
    // doesn't flicker every turret in the clip.
    this.mat = new THREE.MeshLambertMaterial({ color: spec.color });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.kindIdx = kindIdx;
    this.pos.copy(pos);
    this.mesh.position.copy(pos).add(new THREE.Vector3(0, spec.h, 0));
    scene.add(this.mesh);
  }

  hp = 100;
  /** Hit events carry hp - 0 is the down state, >0 back up. The delta vs
   *  the last seen hp IS the damage number (no separate field recorded). */
  setHp(hp: number): number {
    const delta = this.hp - hp;
    this.hp = hp;
    this.mat.color.copy(this.baseColor).multiplyScalar(hp > 0 ? 1 : 0.25);
    return delta;
  }

  /** Keyframe application - a Bounce carries the launch pos+vel of a hop;
   *  zero vel is a landing. Hard-snap: keyframes are sparse (hop cadence),
   *  and the arc re-integration is exact, so drift stays sub-pixel. */
  applyKeyframe(pos: THREE.Vector3, vel: THREE.Vector3): void {
    this.pos.copy(pos);
    this.vel.copy(vel);
    this.mesh.position.copy(pos);
    const spec = KIND_SPECS[this.kindIdx] ?? KIND_SPECS[0]!;
    this.mesh.position.y += spec.h;
  }

  /** Ballistic drift between keyframes - identical arc to the live replica
   *  (same gravity, zero drag); hopperLand keyframes heal any residue. */
  update(dt: number): void {
    if (this.dead) {return;}
    if (this.vel.lengthSq() < 0.0001) {return;}
    this.vel.y += GRAVITY * dt;
    this.pos.addScaledVector(this.vel, dt);
    this.mesh.position.copy(this.pos);
    const spec = KIND_SPECS[this.kindIdx] ?? KIND_SPECS[0]!;
    this.mesh.position.y += spec.h;
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.mesh);
    this.mat.dispose();
  }
}

function kindIdxOf(ev: TargetEvent): number {
  return ev.targetType - TARGETTYPE_DEPLOY_BASE;
}

function boomIfBlast(world: PlaybackWorld, d: PlaybackDeployable, seekTime: number, evTime: number, audible = false): void {
  // Mines and sentry guns pop on destruction - the VFX radius is cosmetic.
  if (d.kindIdx !== 1 && d.kindIdx !== 9) {return;}
  const exp = new Explosion(world.scene, d.pos, false, 0, world.terrain, 1);
  world.explosions.push(exp);
  if (audible) {sfxExplosions.explosionAt(d.pos, d.kindIdx === 9);}
  const ff = seekTime - evTime;
  if (ff > 0) {fastForward(ff, (): boolean => !exp.dead, (s): void => exp.update(s));}
}

export function reconstructSeekDeployable(world: PlaybackWorld, ev: TargetEvent, deadIds: Set<number>, seekTime: number): void {
  const map = world.playbackDeployableById;
  if (deadIds.has(ev.targetType * 65_536 + ev.targetId)) {
    if (ev.eventType === TargetEventType.Destroyed) {
      const d = map.get(ev.targetId);
      if (d) {boomIfBlast(world, d, seekTime, ev.timestamp);}
    }
    return;
  }

  if (ev.eventType === TargetEventType.Spawned) {
    map.set(ev.targetId, new PlaybackDeployable(world.scene, kindIdxOf(ev), new THREE.Vector3(ev.posX, ev.posY, ev.posZ)));
    return;
  }

  const d = map.get(ev.targetId);
  if (!d || d.dead) {return;}
  d.pos.set(ev.posX, ev.posY, ev.posZ);
  if (ev.eventType === TargetEventType.Hit) {d.setHp(ev.health);}
  if (ev.eventType === TargetEventType.Bounce) {d.vel.set(ev.velX, ev.velY, ev.velZ);}
}

export function applyPlaybackDeployableEvent(world: PlaybackWorld, ev: TargetEvent): void {
  const map = world.playbackDeployableById;
  if (ev.eventType === TargetEventType.Spawned) {
    if (map.has(ev.targetId)) {return;}
    map.set(ev.targetId, new PlaybackDeployable(world.scene, kindIdxOf(ev), new THREE.Vector3(ev.posX, ev.posY, ev.posZ)));
    return;
  }

  const d = map.get(ev.targetId);
  if (!d || d.dead) {return;}

  if (ev.eventType === TargetEventType.Bounce) {
    d.applyKeyframe(new THREE.Vector3(ev.posX, ev.posY, ev.posZ), new THREE.Vector3(ev.velX, ev.velY, ev.velZ));
    return;
  }
  if (ev.eventType === TargetEventType.Hit) {
    const dmg = d.setHp(ev.health);
    if (dmg > 0) {world.damageNumberManager.spawn(d.pos, dmg, '#ffffff', world.camera);}
    return;
  }
  if (ev.eventType === TargetEventType.Destroyed) {
    d.dead = true;
    boomIfBlast(world, d, 0, 0, true);
    // Live path fizzle-pops non-blast deployables too (deployables.ts):
    // turret booms big, station/drone/shield pop small.
    if (d.kindIdx === 0) {sfxExplosions.explosionAt(d.pos, true);}
    else if (d.kindIdx === 2 || d.kindIdx === 3 || d.kindIdx === 4) {sfxExplosions.explosionAt(d.pos, false);}
    d.dispose(world.scene);
    map.delete(ev.targetId);
  }
}

/** Per-frame drift tick - call alongside updatePlaybackCreatures. */
export function updatePlaybackDeployables(world: PlaybackWorld, dt: number): void {
  for (const d of world.playbackDeployableById.values()) {d.update(dt);}
}

export function clearPlaybackDeployables(world: PlaybackWorld): void {
  for (const d of world.playbackDeployableById.values()) {d.dispose(world.scene);}
  world.playbackDeployableById.clear();
}
