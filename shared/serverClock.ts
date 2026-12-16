/** Shared client-side server-clock estimator. The ping stamp + half-RTT
 *  geometry is the primary estimate; fireAt feedback only corrects the
 *  residual asymmetry that geometry cannot see. Feedback must be
 *  persistence-gated: one queue-noisy uplink sample otherwise corrects the
 *  clock in the wrong direction, the next claims measure the overshoot as
 *  real bias, and the loop oscillates hundreds of ms (prod netbot reports
 *  swung clk from +200 to -886 while smp stayed at +200). */
type ClockSample = { at: number; rtt: number; offset: number; exact: boolean };

function bestClockSample(ring: ClockSample[]): ClockSample {
  const exacts = ring.filter((s): boolean => s.exact);
  const candidates = exacts.length > 0 ? exacts : ring;
  let best = candidates[candidates.length - 1]!;
  for (const s of candidates) {
    if (s.rtt < best.rtt) {best = s;}
  }
  return best;
}

export class ServerClock {
  private offset = 0;
  private synced = false;
  private biasSign = 0;
  private biasStreakN = 0;
  private readonly sampleRing: ClockSample[] = [];
  /** Last raw geometry sample and server feedback, pre-filter. */
  sampleMs: number | undefined;
  biasMs: number | undefined;

  get isSynced(): boolean { return this.synced; }
  get offsetMs(): number { return this.offset; }
  get biasStreak(): number { return this.biasStreakN; }

  pingReceived(timestamp: number, rttMs: number, rxAt: number, clkBias?: number, exact = false): void {
    const sample = timestamp + rttMs / 2 - rxAt;
    this.sampleMs = sample;
    // Queue noise is one-sided and bursty, while clock truth changes slowly.
    // Filter like NTP: keep recent probes and steer from the least-delayed
    // one instead of letting a single backed-up reliable batch reseat the
    // clock hundreds of ms in the wrong direction. Echo-paired samples win
    // outright: pairing each stamp with its own measured RTT removes the
    // previous-probe mismatch that approximate bootstrap samples carry.
    this.sampleRing.push({ at: rxAt, rtt: rttMs, offset: sample, exact });
    const cutoff = rxAt - 60_000;
    while (this.sampleRing.length > 0 && this.sampleRing[0]!.at < cutoff) {this.sampleRing.shift();}
    if (this.sampleRing.length > 20) {this.sampleRing.shift();}
    const best = bestClockSample(this.sampleRing);
    const geometry = best.offset;
    if (!this.synced || Math.abs(geometry - this.offset) > 200) {
      this.offset = geometry;
      this.synced = true;
    } else {
      this.offset += (geometry - this.offset) * 0.2;
    }

    if (clkBias !== undefined && Number.isFinite(clkBias)) {
      this.biasMs = clkBias;
      if (Math.abs(clkBias) < 30) {
        this.biasSign = 0;
        this.biasStreakN = 0;
      } else {
        const sign = clkBias > 0 ? 1 : -1;
        this.biasStreakN = sign === this.biasSign ? this.biasStreakN + 1 : 1;
        this.biasSign = sign;
        // The first large reading can be a queued/resent claim. A persistent
        // asymmetric link repeats the same sign on the next probe; only then
        // close the loop, keeping the proportional gain that converges quickly.
        if (this.biasStreakN >= 2) {this.offset += clkBias * 0.6;}
      }
    }

    // Physical bound: the stamp+rtt/2 sample can miss the true offset by at
    // most half the clean RTT, even on a perfectly asymmetric link. Feedback
    // may trim inside that interval, but anything beyond it is necessarily
    // queue/measurement noise or control overshoot, not wire asymmetry.
    const bound = best.rtt / 2;
    this.offset = Math.min(geometry + bound, Math.max(geometry - bound, this.offset));
  }

  serverNow(localNow: number): number | undefined {
    return this.synced ? localNow + this.offset : undefined;
  }

  /** A process/tab freeze invalidates both clock continuity and feedback
   *  persistence; the next probe must reseat instead of blending pre-sleep
   *  time into post-wake claims. */
  invalidate(): void {
    this.synced = false;
    this.biasSign = 0;
    this.biasStreakN = 0;
    this.sampleRing.length = 0;
  }
}
