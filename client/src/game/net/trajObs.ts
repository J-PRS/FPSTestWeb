/** Trajectory observability state, kept leaf-only so diagnostics renderers
 *  can read it without importing the wire probe that writes it. */

export const kfDevStats = { n: 0, sum: 0, max: 0, over1: 0, over3: 0,
  earlyN: 0, earlySum: 0, midN: 0, midSum: 0, lateN: 0, lateSum: 0, earlyAlongSum: 0, earlyLatSum: 0 };
/** Per-shell signed first-keyframe along-track birth error (seconds x
 *  speed, meters; signed: + = replica ahead of authority). The shape
 *  discriminates the mechanism: uniform wide = tick/flush phase,
 *  peaked symmetric = queue noise, one-sided = systematic bias the
 *  feedback loop failed to center. */
export const earlyAlongSigned: number[] = [];
export const earlyAlongWt: number[] = [];
export const earlyAlongDt: number[] = [];
/** Self-calibrating birth-lead bias: the first keyframe of each shell
 *  measures how far the replica's birth epoch sits from authority along
 *  the flight direction - that error is systematic per connection (clock
 *  bias + mean transit) and repeats identically for every spawn, so an
 *  EMA of it corrects FUTURE birth advances without ever trusting the
 *  clock. Positive = replicas are born ahead of authority. */
export const birthLeadBias = { seconds: 0, n: 0 };

/** Last exact one-way echo transit. The value is observability state;
 *  the behavior intentionally uses each message's own elapsed lifetime
 *  rather than a cross-shell smoother. */
export const echoTransit = { seconds: -1, n: 0 };

/** Recent keyframe correction events. Aggregate kfDev cannot distinguish
 * a stale epoch, a real mirror divergence, and a clock artifact; the ring
 * carries the exact inputs for the next dump. */
export interface KfEvent {
  id: string;
  wt: number;
  age: number;
  elapsed: number;
  /** elapsed-age in ms - wire transit/backlog staleness of this keyframe. */
  lagMs: number;
  dtMs: number;
  dev: number;
  dx: number;
  dy: number;
  dz: number;
  clk?: number;
  stale?: boolean;
}
export const kfEvents: KfEvent[] = [];
/** Largest correction measurements, newest-first-ish but ordered by dev.
 *  The recent ring evicts the one catastrophic row under high keyframe
 *  volume exactly when that row is the evidence needed. */
export const kfWorst: KfEvent[] = [];

/** Low-water keyframe transit estimate and stale-drop census. Lag far
 *  above the connection's normal transit means a newer periodic keyframe
 *  is already behind it on the ordered reliable lane. */
export const kfLag = { baseSec: -1, staleDrops: 0, n: 0 };
