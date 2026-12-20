/** Birth lag-window machinery, extracted from CombatHandler (burn-down,
 *  pure move): how the server ages a fire claim into shell birth
 *  fast-forward and shooter-frame rewind depth. The window's truth is
 *  the claim's own measured age; the floor/cap envelope exists for
 *  clock-bias noise and forgery bounds, and every ms of error displaces
 *  the server shell speed-proportionally along its flight line. */
import { logger } from './logger.ts';
import { wallNow } from './wallClock.ts';

export interface LagWindowDeps {
  transitOf?: (playerId: string) => number;
  transitVarOf?: (playerId: string) => number;
  uplinkBiasOf?: (playerId: string) => number | undefined;
}

/** Floor scale law (convicted in production 2026-12-20): batching is
 *  real flight time, so the corrected window's only error source is
 *  clock-bias error. A converged bias caps the floor at 10ms of EMA
 *  noise guard - a transit-scale floor there manufactured over-aging
 *  (truthful 24.7ms claim force-aged to 83.6ms). The transit-scale
 *  floor survives only in the unconverged-bias window, where a
 *  collapsed reading can be a wrong clock rather than a fast claim. */
function windowFloor(bias: number | undefined, transit: number, tvar: number): number {
  const scale = Math.max(transit - 2 * tvar, 0);
  if (bias === undefined) {return scale;}
  return Math.min(scale, 10);
}

/** Window clamp, pure for the complexity ratchet: floor guards bias
 *  noise, the ceiling bounds dodge compression at 1.5s of shell age.
 *  capFloor scales with the link: on a zero-loss link a flat floor
 *  over-aged shells visibly past the painted arc; 40ms covers tick
 *  quantization and OS batching residue there. */
function clampWindow(corrected: number, floor: number, transit: number, tvar: number): number {
  const bound = transit + 3 * tvar + 60;
  const capFloor = Math.max(40, transit * 2 + 30);
  return Math.min(Math.max(corrected, floor), Math.max(bound, capFloor, 1500));
}

interface WindowMsg { fireAt?: number; shotId?: string; weaponType?: number; arrivedAt?: number }

export class LagWindow {
  constructor(private readonly deps: LagWindowDeps, private readonly hb: (key: string, n?: number) => void) {}

  private readonly lagZeroLogAt = new Map<string, number>();

  windowMs(playerId: string, msg: WindowMsg): number {
    if (typeof msg.fireAt !== 'number') {
      // Pre-sync claims (post-reconnect before the clock re-converges)
      // omit fireAt entirely: zero fast-forward births the shell trailing
      // the painted arc by the full transit+queue - meters at bolt speed.
      // The transit EMA is the best available age estimate in exactly
      // that window; the claim still cannot forge ahead because the
      // value is server-measured.
      return this.deps.transitOf?.(playerId) ?? 0;
    }
    const raw = wallNow() - msg.fireAt;
    this.noteBirthDecomposition(msg);
    const bias = this.deps.uplinkBiasOf?.(playerId);
    if (bias === undefined) {this.hb('shot.lagBiasMissing');}
    if (raw < 0) {this.hb('shot.lagRawNeg');}
    const corrected = raw - (bias ?? 0);
    this.hb('shot.corrSumMs', corrected);
    // Unforgeable floor: the converged server-side transit estimate minus
    // a jitter margin. Per-shot fireAt noise can still push the corrected
    // window negative even after bias convergence (worker/OS batching
    // residue), and a zero window is catastrophic - the server arc trails
    // the painted arc by the full transit (the 20-110m splice class) -
    // while over-aging by a few ms sits inside the slack gates. The risk
    // is asymmetric, so the per-shot measurement may only ADD excess over
    // the floor, never subtract below it. The floor is 0 until the transit
    // EMA converges, so join behavior is unchanged, and it only ever
    // reflects physical transit: raising it requires a genuinely slower
    // link, which buys the forger nothing.
    const transit = this.deps.transitOf?.(playerId) ?? 0;
    const tvar = this.deps.transitVarOf?.(playerId) ?? 0;
    const floor = windowFloor(bias, transit, tvar);
    if (corrected < floor) {this.hb('shot.lagFloored');}
    // Over-aging cap: honest transit + jitter + slack, since over-aging
    // races the server arc ahead of the painted arc (JP's bombard/
    // cannon class) - but a tight cap misreads loss-inflated TRUE
    // transit as inflation: degraded-tier claims really transit
    // 550ms-2s in blackout tails (postscript 28 decomposition) and
    // truncating under-ages the birth by exactly the truncation
    // (measured: bind-splice 25m pure along-track, phantoms). The
    // forgery the tight cap targeted - aging shells past terrain - is
    // structurally dead: birthFastForward sweeps the aged arc WITH
    // collision resolution. Residual exposure is dodge compression,
    // bounded at 1.5s of shell age.
    const lagMs = clampWindow(corrected, floor, transit, tvar);
    const bound = transit + 3 * tvar + 60;
    const upMs = typeof msg.arrivedAt === 'number' ? msg.arrivedAt - msg.fireAt : undefined;
    const queueMs = typeof msg.arrivedAt === 'number' ? Math.max(wallNow() - msg.arrivedAt, 0) : undefined;
    this.noteForensics(playerId, msg, { raw, bias, corrected, transit, tvar, floor, bound, lagMs, upMs, queueMs });
    return lagMs;
  }

  /** Birth-age decomposition counters, per stage: raw splits into
   *  claimed uplink (arrival - fireAt, carries client clock error) plus
   *  tick-drain queue (wallNow - arrivedAt, pure server truth). */
  private noteBirthDecomposition(msg: WindowMsg): void {
    if (typeof msg.arrivedAt !== 'number' || typeof msg.fireAt !== 'number') {return;}
    this.hb('shot.qSumMs', Math.max(wallNow() - msg.arrivedAt, 0));
    this.hb('shot.upSumMs', msg.arrivedAt - msg.fireAt);
  }

  /** Throttled per-player decomposition warns for the lag-window edge
   *  cases - inflation past the link-scaled threshold, floor rescues,
   *  collapses. Pure observability, no verdict logic. */
  private noteForensics(playerId: string, msg: { shotId?: string; weaponType?: number }, w: { raw: number; bias?: number; corrected: number; transit: number; tvar?: number; floor: number; bound: number; lagMs: number; upMs?: number; queueMs?: number }): void {
    const { raw, bias, corrected, transit, floor, bound, lagMs, upMs, queueMs } = w;
    const tvar = w.tvar ?? 0;
    // Warn threshold scales with the link: flat 80ms fired constantly on
    // benign batching (input-flush wait + transit honestly totals
    // 90-200ms at 20Hz, and batching is REAL flight time the aging
    // compensates exactly) - the noise buried every genuine anomaly in
    // prod. The suspicious shape is age beyond what batching + transit
    // + jitter can explain: the resend/reorder/clock-garbage classes.
    const suspicious = Math.max(150, transit + 3 * tvar + 100);
    if ((lagMs > suspicious || corrected > suspicious) && this.logThrottle(playerId, 3000)) {
      this.warnInflated(playerId, msg, { raw, bias, corrected, transit, bound, lagMs, upMs, queueMs });
    }
    this.hb('shot.lagSumMs', lagMs);
    this.hb('shot.lagN');
    if (corrected < 1 && floor >= 1) {
      // The floor just rescued a collapsed window - the decomposition
      // names which input lied; raw/bias/corrected are the evidence.
      this.hb('shot.lagZero');
      if (this.logThrottle(playerId, 5000)) {
        logger.warn('lag window rescued by floor', { playerId,
          raw: Number(raw.toFixed(1)), bias: Number((bias ?? 0).toFixed(1)),
          corrected: Number(corrected.toFixed(1)), floor: Number(floor.toFixed(1)),
          biasMissing: bias === undefined ? 1 : 0 });
      }
    } else if (lagMs < 1) {
      this.hb('shot.lagZero');
      if (this.logThrottle(playerId, 5000)) {
        logger.warn('lag window collapsed', { playerId,
          raw: Number(raw.toFixed(1)), bias: Number((bias ?? 0).toFixed(1)),
          corrected: Number(corrected.toFixed(1)), biasMissing: bias === undefined ? 1 : 0 });
      }
    }
  }

  /** Inflated-window warn: the up/queue decomposition convicts which
   *  stage inflated - uplink carries client clock error, queue is pure
   *  server truth. */
  private warnInflated(playerId: string, msg: { shotId?: string; weaponType?: number }, w: { raw: number; bias?: number; corrected: number; transit: number; bound: number; lagMs: number; upMs?: number; queueMs?: number }): void {
    const { raw, bias, corrected, transit, bound, lagMs, upMs, queueMs } = w;
    logger.warn('lag window inflated', { playerId, shot: msg.shotId, wt: msg.weaponType,
      raw: Number(raw.toFixed(1)), bias: Number((bias ?? 0).toFixed(1)),
      corrected: Number(corrected.toFixed(1)), transit: Number(transit.toFixed(1)),
      capped: corrected > Math.max(bound, 100) ? 1 : 0, lagMs: Number(lagMs.toFixed(1)),
      ...(upMs === undefined ? {} : { upMs: Number(upMs.toFixed(1)) }),
      ...(queueMs === undefined ? {} : { queueMs: Number(queueMs.toFixed(1)) }) });
  }

  /** Per-player warn throttle - true when the window since the last
   *  emission exceeds ms (and re-stamps it). */
  private logThrottle(playerId: string, ms: number): boolean {
    const last = this.lagZeroLogAt.get(playerId) ?? 0;
    if (wallNow() - last <= ms) {return false;}
    this.lagZeroLogAt.set(playerId, wallNow());
    return true;
  }
}
