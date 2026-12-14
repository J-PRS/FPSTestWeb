// Predicted-hit ghost claim: when a local shell sweeps a remote body,
// the spot it swept is the best possible drawn-ghost report - the sweep
// pos is already the wire ghost projected to the server's adjudication
// epoch, so the report lands inside the rewind slack by construction.
// aimGhostFor prefers a fresh claim (<~shell transit) over the ray pick.
// Trust model unchanged: this is only a hint - the server still gates
// the spot against rewind/live slack, so a forged claim buys nothing.
export const ghostClaim = { id: '', x: 0, y: 0, z: 0, at: 0, direct: false, shot: undefined as string | undefined };

/** victimId -> performance.now() of the last time a local shell visibly
 *  swept them. The hitvis verdict reads this: a server-confirmed hit on
 *  a victim the shooter never painted is a phantom - the shell the
 *  server paid is not the hit the screen showed. */
export const paintedAt = new Map<string, number>();

/** Paint census - hitvis prints paints vs stamps to split 'sweep never
 *  fired' from 'stamp never created' in the phantom chain. */
export const paintCensus = { paints: 0, ownShellPaints: 0 };

export function noteGhostClaim(id: string, x: number, y: number, z: number, direct: boolean, shot?: string): void {
  paintCensus.paints += 1;
  ghostClaim.id = id; ghostClaim.x = x; ghostClaim.y = y; ghostClaim.z = z;
  ghostClaim.direct = direct;
  ghostClaim.shot = shot;
  ghostClaim.at = performance.now();
  paintedAt.set(id, ghostClaim.at);
  if (paintedAt.size > 32) {
    const [oldest] = [...paintedAt.entries()].toSorted(([, atA], [, atB]) => atA - atB);
    if (oldest) {
      const [oldestId] = oldest;
      paintedAt.delete(oldestId);
    }
  }
}
