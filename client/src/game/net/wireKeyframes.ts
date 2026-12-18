// Wire keyframe processing helpers extracted from net/projectiles.ts
// (file-size ratchet): unsynced-clock snap and orphan discrimination
// counting. Pure shell-timeline bookkeeping.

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

