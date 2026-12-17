/** Per-victim render epoch evidence for predicted paint reports.
 *  The projectile sweep only knows victim positions, so the render priming
 *  pass leaves the staleness of the drawn sample here; noteGhostClaim then
 *  pins the exact view epoch instead of making the server infer it. */
export interface PaintVictimState {
  viewLagMs: number;
  simulating: boolean;
}

const states = new Map<string, PaintVictimState>();

export function notePaintVictimState(id: string, state: PaintVictimState): void {
  states.set(id, state);
}

export function paintVictimState(id: string): PaintVictimState | undefined {
  return states.get(id);
}
