// Deployable rest resolution - the surface a planted item lands on.
// Extracted verbatim from RoomDeployables.groundY so client and server
// resolve the SAME rest height from one implementation: the replica
// echoes the server's y today, and the client pod visual seats itself -
// when both consume this, a fix lands once (the mirror class the pickup
// tumble extraction already killed for nuggets).
//
// abs/max are exact in IEEE754 everywhere - no dmath needed here (no
// trig/sqrt in the computation).

import type { StructureCollider } from './ballCollide.ts';
import { segSolidHit } from './solidWorld.ts';
import { hmHeight, hmChord, type Heightfield } from './heightfield.ts';

export const PLANT_FLOAT = 3;

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** The surface a planted item should rest on: highest structure top
 *  under the claimed point, else terrain. A claim floating more than
 *  PLANT_FLOAT above it is pulled down - "server decides" applies to
 *  the landing spot too, and the replica echoes this y verbatim. */
export function deployRestY(
  pos: Vec3Like,
  colliders: readonly StructureCollider[],
  field: Heightfield | null,
): number {
  // Claimed point inside a solid: the downward ray starts inside the
  // collider and the item would plant invisibly inside a wall. Lift to
  // the containing collider's top - same "buried claim surfaces" rule.
  let insideTop = -Infinity;
  for (const c of colliders) {
    const ox = pos.x - c.cx, oz = pos.z - c.cz;
    const lx = ox * c.cos + oz * c.sin;
    const lz = -ox * c.sin + oz * c.cos;
    if (Math.abs(lx) > c.hx || Math.abs(lz) > c.hz) {continue;}
    if (c.dome) {
      const cy0 = c.cy - c.hy;
      const dd = ox * ox + (pos.y - cy0) * (pos.y - cy0) + oz * oz;
      const inside = pos.y < cy0 ? Math.abs(pos.y - c.cy) <= c.hy : dd <= c.dome * c.dome;
      if (inside) {insideTop = Math.max(insideTop, cy0 + c.dome);}
    } else if (Math.abs(pos.y - c.cy) <= c.hy) {
      insideTop = Math.max(insideTop, c.cy + c.hy);
    }
  }
  if (insideTop > -Infinity) {return insideTop;}
  // Chord-augmented floor - the replica renders on the drawn mesh, so
  // "terrain" here must mean the surface the client draws, not the
  // smooth field under it (same law as nuggets/flags/bot shadows).
  const floor = field ? Math.max(hmHeight(field, pos.x, pos.z), hmChord(field, pos.x, pos.z)) : pos.y;
  const hit = segSolidHit(
    { x: pos.x, y: pos.y + 0.5, z: pos.z },
    { x: pos.x, y: floor - 1, z: pos.z },
    colliders,
  );
  const support = hit ? hit.y : floor;
  if (pos.y > support + PLANT_FLOAT) {return support;}
  if (pos.y < support - PLANT_FLOAT) {return support;} // buried claim - lift to the surface
  return pos.y;
}
