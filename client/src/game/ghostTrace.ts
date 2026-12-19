// Ghost-epoch trace - samples the three positions a remote body wears at
// once: rendered (interp), wire (last record), ghost (lag-comp epoch the
// server validates against). The ?debug wireframes show them live; this
// ring makes the soak measurable - pairwise divergence percentiles plus
// the worst rows, so "the yellow capsule was way off" becomes a number.
//
// rw  = rendered↔wire - interpolation lag, the delay you see
// wg  = wire↔ghost - lag-comp projection distance (viewLag of travel)
// rg  = rendered↔ghost - what you see vs what the server judges
// rg >> 0 is the class that makes honest shots whiff visually.

import * as THREE from 'three';
import { registerDiag } from '../core/fxDiag.js';
import type { RemotePlayer } from '../entities/RemotePlayer.js';

const SAMPLE_MS = 100;
const MAX_ROWS = 6000;
const scratch = new THREE.Vector3();

interface GhostRow {
  t: number; id: string;
  rw: number; wg: number; rg: number;
  /** Vertical share of rg - a floorToGround lift is pure Y, path/steer
   *  divergence is mostly XZ. Tells which post-sample correction owns it. */
  rgY: number;
  /** Speed of the wire record at sample time - divergence means more at
   *  60m/s than at 5m/s. */
  spd: number;
  /** Teleport/reseat artifact (km-scale wire jump or impossible speed) -
   *  excluded from the percentiles; not interpolation evidence. */
  tp: boolean;
  /** Interp phase flags at sample time - identifies WHICH mechanism let
   *  rendered diverge from the ghost (DR free-run, converge steer,
   *  extrapolation cap, or plain silence). */
  sim: boolean; conv: boolean; cap: boolean;
  /** Wall-ms since the last server update - separates "buffered interp"
   *  (fresh) from "no wire truth arrived" (stale). */
  silence: number;
  /** Raw render-clock overrun past the newest usable snapshot. CAP alone
   *  cannot split a one-interval coast from a multi-second post-gap tail. */
  overMs: number;
  /** Age of the newest usable buffered snapshot - unlike silence, stale
   *  unordered rows cannot make this look fresh. */
  snapAgeMs: number;
  /** Buffer intent vs literal view epoch: separates a deliberately deep
   *  interpolation cushion from extrapolation overshoot. */
  delayMs: number;
  lagMs: number;
  arrMs: number;
}
const rows: GhostRow[] = [];
let nextAt = 0;

export function sampleRemoteGhosts(remotes: Iterable<RemotePlayer>): void {
  const now = performance.now();
  if (now < nextAt) {return;}
  nextAt = now + SAMPLE_MS;
  for (const rp of remotes) {
    if (rp.localDriven || rp.isDead || rp.lastUpdateTime <= 0) {continue;}
    const g = rp.ghostPosition(scratch);
    const w = rp.wirePosition;
    const r = rp.position;
    const rw = Math.hypot(r.x - w.x, r.y - w.y, r.z - w.z);
    const wg = Math.hypot(w.x - g.x, w.y - g.y, w.z - g.z);
    const rg = Math.hypot(r.x - g.x, r.y - g.y, r.z - g.z);
    const spd = Math.hypot(rp.vel.x, rp.vel.y, rp.vel.z);
    // Teleport/reseat artifact: a respawn or lane reseat jumps the wire
    // position kilometers while the render side is still old, and the
    // velocity estimate spikes to absurd values. Those rows are not
    // interpolation evidence - keeping them set the ghost max to 18177m.
    const tp = rw > 500 || spd > 300;
    rows.push({
      t: now, id: rp.playerId, rw, wg, rg, rgY: Math.abs(r.y - g.y), tp,
      spd,
      sim: rp.isSimulating, conv: rp.interpConverging, cap: rp.interpAtCap,
      silence: Date.now() - rp.lastUpdateTime,
      overMs: rp.interpRenderOvershootMs,
      snapAgeMs: rp.interpNewestSnapshotAgeMs,
      delayMs: rp.renderDelayMs,
      lagMs: rp.viewLagMs,
      arrMs: rp.interpArrivalIntervalMs,
    });
  }
  if (rows.length > MAX_ROWS) {rows.splice(0, rows.length - MAX_ROWS);}
}

function pct(vals: number[], f: number): number {
  if (vals.length === 0) {return 0;}
  const s = vals.slice().toSorted((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * f))]! * 100) / 100;
}

registerDiag('ghosts', () => {
  const live = rows.filter((r): boolean => !r.tp);
  const rw = live.map((r) => r.rw);
  const wg = live.map((r) => r.wg);
  const rg = live.map((r) => r.rg);
  const now = performance.now();
  const worst = live.slice().toSorted((a, b) => b.rg - a.rg).slice(0, 5)
    .map((r) => `${r.id.slice(0, 12)} rg=${r.rg.toFixed(1)} rgY=${r.rgY.toFixed(1)} rw=${r.rw.toFixed(1)} wg=${r.wg.toFixed(1)} @${Math.round(r.spd)}m/s ${r.sim ? 'SIM' : ''}${r.conv ? 'CONV' : ''}${r.cap ? 'CAP' : ''} sil=${Math.round(r.silence)}ms snap=${Math.round(r.snapAgeMs)}ms over=${Math.round(r.overMs)}ms lag=${Math.round(r.lagMs)}/${Math.round(r.delayMs)}ms arr=${Math.round(r.arrMs)}ms ago=${Math.round(now - r.t)}ms`);
  return {
    ghosts: {
      n: live.length,
      teleport: rows.length - live.length,
      rw: { p50: pct(rw, 0.5), p95: pct(rw, 0.95), max: rw.length > 0 ? Math.max(...rw).toFixed(1) : 0 },
      wg: { p50: pct(wg, 0.5), p95: pct(wg, 0.95), max: wg.length > 0 ? Math.max(...wg).toFixed(1) : 0 },
      rg: { p50: pct(rg, 0.5), p95: pct(rg, 0.95), max: rg.length > 0 ? Math.max(...rg).toFixed(1) : 0 },
      worst,
    },
  };
});
