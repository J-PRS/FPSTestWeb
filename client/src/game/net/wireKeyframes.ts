// Wire keyframe processing helpers extracted from net/projectiles.ts
// (file-size ratchet): the C6 backup buffer, unsynced-clock snap, and
// orphan discrimination counting. Pure shell-timeline bookkeeping.

import { parityProbes } from '../parity.js';
import type { Projectile } from '../../projectiles/Projectile.js';

const seenShellIds = new Set<string>();
const seenShellRing: string[] = [];
export function noteShellId(id: string): void {
  if (seenShellIds.has(id)) {return;}
  seenShellIds.add(id);
  seenShellRing.push(id);
  if (seenShellRing.length > 600) {seenShellIds.delete(seenShellRing.shift()!);}
}

/** C6 backup path: never reseat - buffer the keyframe on the shell
 *  timeline. interpWire renders exact history from these; the render
 *  target trails far enough behind that this bounce is already committed
 *  history before it becomes visible. Out-of-order or duplicate keyframes
 *  insert by age so a reordered packet can't scramble the timeline.
 *  arrivalWall is transit-compensated: the keyframe is already one uplink
 *  old when it lands, and stamping raw arrival would regress the
 *  server-age estimate by that transit at every handoff. */
export function bufferC6Keyframe(rp: Projectile, age: number, position: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }, transitMs: number): void {
  const kf = { age, x: position.x, y: position.y, z: position.z, vx: velocity.x, vy: velocity.y, vz: velocity.z, arrivalWall: performance.now() - transitMs };
  const buf = rp.kfBuf;
  if (buf.length > 0 && age < buf[buf.length - 1].age) {
    let ins = buf.length;
    while (ins > 0 && buf[ins - 1].age > age) {ins -= 1;}
    buf.splice(ins, 0, kf);
  } else {buf.push(kf);}
  if (buf.length > 16) {buf.splice(0, buf.length - 16);}
}

/** Culled-vs-dead discrimination: distant shells never replicate here
 *  at all, yet their keyframes broadcast to everyone - that traffic is
 *  structural noise, not a leak. A keyframe for a shell this client DID
 *  replicate (id in the seen set) means the replica died before the
 *  correction landed - either honest death ordering or chaos-divergent
 *  early death, the only share worth counting. */
/** Unsynced clock: the snap alone is still the correction - the next
 *  regular tick replays forward from server truth regardless. The
 *  keyframe age is the shell's own timeline (not wall-clock), so it
 *  reseats even here: pos/vel now hold the state valid AT that age, and
 *  a drifted clock would skew fuse timing and the death-probe epoch math
 *  against a correctly-placed shell. */
export function snapKeyframeUnsynced(rp: Projectile, position: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }, age: number | undefined): void {
  rp.pos.set(position.x, position.y, position.z);
  rp.vel.set(velocity.x, velocity.y, velocity.z);
  if (age !== undefined) {rp.age = age;}
}

export function countOrphanKeyframe(projectileId: string): void {
  if (seenShellIds.has(projectileId)) {parityProbes.keyframeDeadLate = (parityProbes.keyframeDeadLate ?? 0) + 1;}
  else {parityProbes.keyframeUnbound = (parityProbes.keyframeUnbound ?? 0) + 1;}
}

