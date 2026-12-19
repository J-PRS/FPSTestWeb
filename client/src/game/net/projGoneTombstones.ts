export interface WireGoneTombstone {
  shotId?: string;
  position?: { x: number; y: number; z: number };
  srvAge?: number;
  fizzle?: boolean;
  planted?: boolean;
  hit?: boolean;
  contactT?: number;
  contactBackMs?: number;
}

const tombs = new Map<string, WireGoneTombstone>();
const ring: string[] = [];
const CAP = 1024;

/** Projectile ids are monotone inside a room epoch. Remembering the final
 *  edge lets an out-of-order spawn die immediately instead of becoming a
 *  zombie; path-diverse volatile copies may arrive before the reliable spawn. */
export function noteWireGone(projectileId: string, edge: WireGoneTombstone): void {
  if (!tombs.has(projectileId)) {ring.push(projectileId);}
  tombs.set(projectileId, edge);
  while (ring.length > CAP) {tombs.delete(ring.shift()!);}
}

export function wireGone(projectileId: string): WireGoneTombstone | undefined {
  return tombs.get(projectileId);
}

export function resetWireGoneTombstones(): void {
  tombs.clear();
  ring.length = 0;
}
