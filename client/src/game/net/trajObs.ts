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
 *  clock. Positive = replicas are born behind authority. */
export const birthLeadBias = { seconds: 0, n: 0 };

/** Smoothed one-way echo transit state. Per-message (serverNow - srvT)
 *  carries one-way jitter (+-10-30ms at prod); the smoother lives in
 *  trajProbe, this module only owns the mutable measurement. */
export const echoTransit = { seconds: -1, n: 0 };
