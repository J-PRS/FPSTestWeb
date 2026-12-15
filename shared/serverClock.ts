/** Shared client-side server-clock estimator. The ping stamp + half-RTT
 *  geometry is the primary estimate; fireAt feedback only corrects the
 *  residual asymmetry that geometry cannot see. Feedback must be
 *  persistence-gated: one queue-noisy uplink sample otherwise corrects the
 *  clock in the wrong direction, the next claims measure the overshoot as
 *  real bias, and the loop oscillates hundreds of ms (prod netbot reports
 *  swung clk from +200 to -886 while smp stayed at +200). */
export class ServerClock {
  private offset = 0;
  private synced = false;
  private biasSign = 0;
  private biasStreakN = 0;
  private readonly rttRing: { at: number; rtt: number }[] = [];
  /** Last raw geometry sample and server feedback, pre-filter. */
  sampleMs: number | undefined;
  biasMs: number | undefined;

  get isSynced(): boolean { return this.synced; }
  get offsetMs(): number { return this.offset; }
  get biasStreak(): number { return this.biasStreakN; }

  pingReceived(timestamp: number, rttMs: number, rxAt: number, clkBias?: number): void {
    const floor = this.noteRtt(rttMs, rxAt);
    const sample = timestamp + rttMs / 2 - rxAt;
    this.sampleMs = sample;
    if (!this.synced || Math.abs(sample - this.offset) > 200) {
      this.offset = sample;
      this.synced = true;
    } else {
      this.offset += (sample - this.offset) * 0.2;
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
    const bound = floor / 2;
    this.offset = Math.min(sample + bound, Math.max(sample - bound, this.offset));
  }

  private noteRtt(rttMs: number, at: number): number {
    if (Number.isFinite(rttMs) && rttMs > 0) {this.rttRing.push({ at, rtt: rttMs });}
    const cutoff = at - 60_000;
    while (this.rttRing.length > 0 && this.rttRing[0]!.at < cutoff) {this.rttRing.shift();}
    let min = Infinity;
    for (const e of this.rttRing) {if (e.rtt < min) {min = e.rtt;}}
    return min === Infinity ? Math.max(0, rttMs) : min;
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
  }
}
