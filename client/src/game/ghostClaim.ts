// Predicted-hit ghost claim: when a local shell sweeps a remote body,
// the spot it swept is the best possible drawn-ghost report - the sweep
// pos is already the wire ghost projected to the server's adjudication
// epoch, so the report lands inside the rewind slack by construction.
// aimGhostFor prefers a fresh claim over the ray pick. 2500ms covers
// spawn-echo divergence plus slow server-shell catchup on long-flight
// projectiles; exact shot ids prevent one pull inheriting another's paint.
// Trust model unchanged: this is only a hint - the server still gates
// the spot against rewind/live slack, so a forged claim buys nothing.
import { paintVictimState } from './paintVictimState.js';

export interface PaintedGhost { id: string; x: number; y: number; z: number; at: number; direct: boolean; shot?: string; viewLagMs?: number; sent?: number; splash?: boolean }

export const ghostClaim: PaintedGhost = { id: '', x: 0, y: 0, z: 0, at: 0, direct: false };
/** 2.5s of chaingun-rate exact evidence is ~28 unique shots; 32 keeps
 *  every painted pull reportable without changing the one-report tail. */
export const GHOST_CLAIM_CAP = 32;
export const ghostClaims: PaintedGhost[] = [];

/** victimId -> performance.now() of the last time a local shell visibly
 *  swept them. The hitvis verdict reads this: a server-confirmed hit on
 *  a victim the shooter never painted is a phantom - the shell the
 *  server paid is not the hit the screen showed. */
export const paintedAt = new Map<string, number>();

/** Paint census - hitvis prints paints vs stamps to split 'sweep never
 *  fired' from 'stamp never created' in the phantom chain. */
export const paintCensus = { paints: 0, ownShellPaints: 0, evidenceTx: 0, evidenceUnsent: 0, evidenceWidMiss: 0 };

export function noteGhostClaim(id: string, x: number, y: number, z: number, direct: boolean, shot?: string): void {
  paintCensus.paints += 1;
  const view = paintVictimState(id);
  const viewLag = view !== undefined && Number.isFinite(view.viewLagMs) ? { viewLagMs: Math.max(0, view.viewLagMs) } : {};
  const row: PaintedGhost = { id, x, y, z, at: performance.now(), direct, sent: 0, ...(shot === undefined ? {} : { shot }), ...viewLag };
  ghostClaim.id = row.id; ghostClaim.x = row.x; ghostClaim.y = row.y; ghostClaim.z = row.z;
  ghostClaim.at = row.at; ghostClaim.direct = row.direct; ghostClaim.shot = row.shot; ghostClaim.viewLagMs = row.viewLagMs;
  const prior = row.shot === undefined ? -1 : ghostClaims.findIndex((c): boolean => c.id === row.id && c.shot === row.shot);
  if (prior >= 0) {ghostClaims[prior] = row;}
  else {ghostClaims.push(row);}
  if (ghostClaims.length > GHOST_CLAIM_CAP) {
    const evicted = ghostClaims.shift();
    if ((evicted?.sent ?? 0) === 0) {paintCensus.evidenceUnsent += 1;}
  }
  paintedAt.set(id, ghostClaim.at);
  if (paintedAt.size > 32) {
    const [oldest] = [...paintedAt.entries()].toSorted(([, atA], [, atB]) => atA - atB);
    if (oldest) {
      const [oldestId] = oldest;
      paintedAt.delete(oldestId);
    }
  }
}
/** Exact evidence has one causal job: prove the hit until authority
 *  answers. Once the matching hit edge lands, further retransmission is
 *  pure victim-death/noise traffic, not redundancy. */
export function consumeGhostClaim(id: string, shot: string): boolean {
  const i = ghostClaims.findIndex((c): boolean => c.id === id && c.shot === shot);
  if (i === -1) {return false;}
  ghostClaims.splice(i, 1);
  return true;
}
/** Splash paint is the same causal evidence shape with a distinct verdict;
 *  the wrapper keeps the body-contact API unchanged. */
export function noteSplashGhostClaim(id: string, x: number, y: number, z: number, shot?: string): void {
  noteGhostClaim(id, x, y, z, false, shot);
  const row = shot === undefined ? undefined : ghostClaims.find((c): boolean => c.id === id && c.shot === shot);
  if (row) {row.splash = true;}
}
