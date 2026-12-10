/** Blast-event ring: mine/deployable detonations pay damage with no
 *  shell in flight, so the victimhit scan reads them as replication gaps
 *  unless the blast position/time is on record. Small ring - the scan
 *  window is 500ms, nothing older is evidence. */
const blastEvents: { x: number; y: number; z: number; t: number }[] = [];
export function noteBlastEvent(pos: { x: number; y: number; z: number }): void {
  blastEvents.push({ x: pos.x, y: pos.y, z: pos.z, t: performance.now() });
  if (blastEvents.length > 32) {blastEvents.shift();}
}
export function nearestBlastEvent(x: number, y: number, z: number, maxAgeMs = 500): number {
  const now = performance.now();
  let best = Infinity;
  for (const b of blastEvents) {
    if (now - b.t > maxAgeMs) {continue;}
    const d = Math.hypot(b.x - x, b.y - y, b.z - z);
    if (d < best) {best = d;}
  }
  return best;
}
