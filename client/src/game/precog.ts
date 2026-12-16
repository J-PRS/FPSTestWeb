/**
 * Precog perk marker - where you will fall if you let go of all inputs.
 * Pure ballistic: current position + velocity, gravity only, terminal
 * velocity clamp, first terrain contact wins. No ground sim, no ski,
 * no sliding - the marker answers "where do I land", nothing after.
 * Self-only informational perk: the server has nothing to enforce,
 * the client reads the mod flag and paints.
 */
import * as THREE from 'three';
import { GRAVITY } from '../../../shared/movement.js';
import { classCapsule } from '../../../shared/botClasses.js';
import { sampleHeight } from '../world/heightmap.js';

/** Falling faster than the sim's terminal velocity changes nothing. */
const TERMINAL = 100;
const STEP = 1 / 30;
const MAX_TIME = 8;
/** Ballistic fall from `pos` (eye) with `vel`: the first terrain contact
 *  point + impact time, or null past MAX_TIME. `eyeHeight` converts the
 *  eye origin to feet - contact is priced on the soles, not the skull. */
export function computeFallPoint(
  pos: { x: number; y: number; z: number }, vel: { x: number; y: number; z: number }, eyeHeight: number,
  heightAt: (x: number, z: number) => number = sampleHeight,
): { x: number; y: number; z: number; t: number } | null {
  let {x, z} = pos;
  let feetY = pos.y - eyeHeight;
  let vy = Math.max(vel.y, -TERMINAL);
  const {x: vx, z: vz} = vel;
  for (let t = STEP; t <= MAX_TIME; t += STEP) {
    vy = Math.max(vy + GRAVITY * STEP, -TERMINAL);
    x += vx * STEP; z += vz * STEP;
    feetY += vy * STEP;
    const h = heightAt(x, z);
    if (feetY <= h) {return { x, y: h, z, t };}
  }
  return null;
}

const _col = new THREE.Color(0.35, 0.9, 1);

/** The world-anchored marker: ground ring + a vertical beam. The beam is
 *  what makes it readable - a flat 1.6m ring is single-digit pixels at
 *  fall distances and edge-on invisible at glancing angles, and terrain
 *  occlusion hid it exactly when the answer was non-obvious (landing in
 *  a dip / behind a ridge). Everything renders depthTest-off like a
 *  waypoint: the point of the perk is seeing the answer THROUGH the hill. */
export class PrecogMarker {
  private group: THREE.Group | null = null;
  private mat: THREE.MeshBasicMaterial | null = null;
  private sx = 0;
  private sy = 0;
  private sz = 0;
  private smoothed = false;
  private lastT = 0;
  private gx = 0;
  private gy = 0;
  private gz = 0;
  private gateT = 0;
  private vis = 0;
  private fade = 1;

  update(scene: THREE.Scene, active: boolean, pos: { x: number; y: number; z: number }, vel: { x: number; y: number; z: number }, eyeHeight: number): void {
    const now = performance.now();
    const dt = this.lastT ? Math.min(0.1, (now - this.lastT) / 1000) : 0;
    this.lastT = now;
    const hit = active ? computeFallPoint(pos, vel, eyeHeight) : null;
    // Distance gate: under 20m the answer is obvious (you can see the
    // ground you are about to hit), so the marker is noise - fade it in
    // 20->30m instead of popping.
    const dist = hit ? Math.hypot(hit.x - pos.x, hit.y - pos.y, hit.z - pos.z) : 0;
    // Confidence gate: the spot must hold within 2m for 200ms before the
    // marker appears, then opacity ramps 0->100% over the next 100ms
    // (full at 300ms). During a true no-input arc the prediction is
    // invariant frame to frame, so it passes trivially; while the player
    // is actively steering the hypothetical answer genuinely is unstable
    // and the marker stays out of the way.
    let target = 0;
    if (hit && dist >= 20) {
      this.fade = Math.min(1, (dist - 20) / 10);
      if (Math.hypot(hit.x - this.gx, hit.y - this.gy, hit.z - this.gz) > 2) {
        this.gx = hit.x; this.gy = hit.y; this.gz = hit.z;
        this.gateT = 0;
      } else {
        this.gateT += dt;
      }
      if (this.gateT >= 0.2) {target = Math.min(1, (this.gateT - 0.2) / 0.1);}
    } else {
      this.gateT = 0;
    }
    // Symmetric visibility: the rise rides the confidence ramp above,
    // the fall is a fixed 150ms fade-out so the marker never pops off -
    // it dissolves parked on its last answer.
    if (target > this.vis) {
      this.vis = target;
    } else {
      this.vis = Math.max(0, this.vis - dt / 0.15);
    }
    if (this.vis <= 0) {
      if (this.group) {this.group.visible = false;}
      this.smoothed = false;
      return;
    }
    const group = this.group ?? this.build(scene);
    group.visible = true;
    if (hit && target > 0) {
      this.track(hit, dt);
      group.position.set(this.sx, this.sy, this.sz);
    }
    if (this.mat) {
      // Slow pulse - motion separates the marker from terrain noise.
      this.mat.opacity = (0.5 + 0.25 * Math.sin(now / 240)) * this.fade * this.vis;
    }
  }

  /** Exponential smoothing on the output: per-frame velocity noise in
   *  the prediction (reconciliation + gravity stepping) otherwise shows
   *  up as positional jitter amplified over the whole fall path. tau
   *  ~80ms kills the buzz without readable lag on real trajectory changes. */
  private track(hit: { x: number; y: number; z: number }, dt: number): void {
    if (this.smoothed) {
      const k = 1 - Math.exp(-dt / 0.08);
      this.sx += (hit.x - this.sx) * k;
      this.sy += (hit.y - this.sy) * k;
      this.sz += (hit.z - this.sz) * k;
    } else {
      this.sx = hit.x; this.sy = hit.y; this.sz = hit.z;
      this.smoothed = true;
    }
  }

  private build(scene: THREE.Scene): THREE.Group {
    this.mat = new THREE.MeshBasicMaterial({
      color: _col, transparent: true, opacity: 0.7,
      depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
    });
    const group = new THREE.Group();
    this.group = group;
    // Flat ring on the impact point - reads as the target.
    const ringGeo = new THREE.RingGeometry(0.55, 0.85, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, this.mat);
    ring.position.y = 0.06;
    // Beam: tall enough to read over the fall distances this perk
    // exists for; slight taper fakes the waypoint-pillar look.
    const beamGeo = new THREE.CylinderGeometry(0.09, 0.16, 7, 8, 1, true);
    beamGeo.translate(0, 3.5, 0);
    const beam = new THREE.Mesh(beamGeo, this.mat);
    group.add(ring, beam);
    group.renderOrder = 999;
    ring.renderOrder = 999;
    beam.renderOrder = 999;
    scene.add(group);
    return group;
  }

  dispose(): void {
    this.smoothed = false;
    this.lastT = 0;
    this.gateT = 0;
    this.vis = 0;
    this.fade = 1;
    if (this.group) {
      this.group.removeFromParent();
      for (const c of this.group.children) {(c as THREE.Mesh).geometry.dispose();}
    }
    this.mat?.dispose();
    this.group = null;
    this.mat = null;
  }
}

/** Minimal shape the tick reads off the local Player - a structural type
 *  so the unit tests don't drag the whole entity in. */
export interface PrecogBody {
  pos: { x: number; y: number; z: number };
  vel: { x: number; y: number; z: number };
  appliedClass: string;
  isDead: boolean;
  mods: { precog: number };
}

const _marker = new PrecogMarker();

/** Per-frame hook (gameLoop): the perk flag decides everything. */
export function precogTick(scene: THREE.Scene, body: PrecogBody): void {
  // A corpse doesn't fall - the ring would park on the body for the respawn wait.
  _marker.update(scene, body.mods.precog > 0 && !body.isDead, body.pos, body.vel, classCapsule(body.appliedClass).eye);
}

export function disposePrecog(): void {
  _marker.dispose();
}
