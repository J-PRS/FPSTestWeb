/**
 * Connection-quality telemetry - ping RTT history, tick-arrival gap
 * tracking, jitter. Pulled out of NetworkManager so the wire manager
 * stays about messages; this is a pure numbers box with no transport.
 */

import { hiddenRecently, stalledRecently } from '../core/frameHealth.js';

const PING_HISTORY_MAX = 10;
const TICK_WINDOW_MS = 5000;
const RTT_REJECT_MS = 10_000;
const QUALITY_HISTORY_MS = 90_000;

interface QualitySample {
  t: number;
  loss: number;
  gap: number;
  ping: number;
  jitter: number;
  pongAge: number;
  stall: boolean;
  hidden: boolean;
}

export class NetTelemetry {
  ping = 0;
  // Timestamped so a hidden-tab pong can't poison jitter for the next
  // 10 probes - a 12s-parked pong is one |ΔRTT| of ~12s in a 9-sample
  // mean (the soak's 2458ms readout), not a real network property.
  private pingHistory: { t: number; rtt: number }[] = [];
  private lastTickAt = 0;
  private firstTickAt = 0;
  private tickWindow: { t: number; missed: number }[] = [];
  // Seq-gap window - REAL loss: a frame whose tickSeq never arrived
  // (server shed under backpressure, or a datagram genuinely dropped).
  // Distinct from arrival gaps below: TCP can't lose a frame, so an
  // arrival gap is coalescing/jitter - "late", never "gone".
  private seqWindow: { t: number; missed: number }[] = [];
  private qualityHistory: QualitySample[] = [];
  private lastQualityAt = 0;
  private lastPongAt = 0;

  constructor(private readonly expectedTickMs: number) {}

  onPong(sentAt: number, now: number): void {
    const rtt = now - sentAt;
    if (rtt < 0 || rtt >= RTT_REJECT_MS) {return;}
    this.ping = Math.round(rtt);
    this.lastPongAt = now;
    this.pingHistory.push({ t: now, rtt });
    while (this.pingHistory.length > PING_HISTORY_MAX || (this.pingHistory.length > 0 && now - this.pingHistory[0]!.t > TICK_WINDOW_MS)) {this.pingHistory.shift();}
  }

  /** A tickSeq hole - the frame never reached us. Called from the wire
   *  decoder when an applied frame's seq jumps by >1. */
  onSeqGap(now: number, skipped: number): void {
    if (skipped <= 0) {return;}
    this.seqWindow.push({ t: now, missed: skipped });
    while (this.seqWindow.length > 0 && now - this.seqWindow[0]!.t > TICK_WINDOW_MS) {this.seqWindow.shift();}
  }

  /** A seq counted missed that arrived late anyway - unordered lanes
   *  reorder constantly; canceling keeps packetLoss honest. */
  onSeqReorder(now: number, count: number): void {
    let left = count;
    for (let i = this.seqWindow.length - 1; i >= 0 && left > 0; i -= 1) {
      const w = this.seqWindow[i]!;
      const take = Math.min(w.missed, left);
      w.missed -= take;
      left -= take;
      if (w.missed === 0) {this.seqWindow.splice(i, 1);}
    }
  }

  // "Loss" over a reliable WS transport isn't packet loss - what players
  // feel is delivery gaps. Track the tick stream: a frame arriving
  // >1 expected-interval late counts the skipped slots as missed. Server-
  // suppressed empty ticks are protocol-explicit non-loss: the frame's
  // quiet count cancels exactly those slots while real lateness remains.
  onTickArrival(now: number, quiet = 0): void {
    if (this.lastTickAt > 0) {
      const gap = now - this.lastTickAt;
      const missed = Math.max(0, Math.round(gap / this.expectedTickMs) - 1 - quiet);
      if (missed > 0) {this.tickWindow.push({ t: now, missed });}
      while (this.tickWindow.length > 0 && now - this.tickWindow[0]!.t > TICK_WINDOW_MS) {this.tickWindow.shift();}
    }
    this.lastTickAt = now;
    if (this.firstTickAt === 0) {this.firstTickAt = now;}
    this.noteQuality(now);
  }

  private windowLoss(now: number, window: { t: number; missed: number }[]): number {
    while (window.length > 0 && now - window[0]!.t > TICK_WINDOW_MS) {window.shift();}
    if (this.lastTickAt === 0 || window.length === 0) {return 0;}
    const missed = window.reduce((s, w): number => s + w.missed, 0);
    // Denominator is ticks since the FIRST tick ever (capped at the
    // window), not since the first miss - a single early gap otherwise
    // divides by a tiny span and pins the display at 100% for minutes.
    const spanMs = Math.max(1, now - this.firstTickAt);
    const expected = Math.max(1, Math.round(Math.min(TICK_WINDOW_MS, spanMs) / this.expectedTickMs));
    return Math.min(100, Math.round((missed / expected) * 100));
  }

  /** True loss - seq holes. ~0 on WS; nonzero on WT datagrams or when
   *  the server sheds frames under backpressure. */
  packetLoss(now: number): number {
    const loss = this.windowLoss(now, this.seqWindow);
    // HUD/clientStats poll this even when ticks have stopped entirely, so
    // a total blackout still leaves a quality sample instead of a hole in
    // the very spike history meant to convict it.
    this.noteQuality(now);
    return loss;
  }

  /** Arrival-cadence gaps - late/coalesced delivery. This is what used
   *  to masquerade as "packet loss" on TCP loopback. */
  deliveryGap(now: number): number {
    return this.windowLoss(now, this.tickWindow);
  }

  /** One quality sample per second for the dump. The instantaneous loss
   *  percentage is otherwise only a rolling 5s window, so a spike that
   *  ended ten seconds before Alt+Q was invisible forever. */
  private noteQuality(now: number): void {
    if (now - this.lastQualityAt < 1000) {return;}
    this.lastQualityAt = now;
    this.qualityHistory.push({
      t: now,
      loss: this.windowLoss(now, this.seqWindow),
      gap: this.deliveryGap(now),
      ping: this.ping,
      jitter: this.jitter(),
      pongAge: this.lastPongAt === 0 ? 0 : now - this.lastPongAt,
      stall: stalledRecently(1000),
      hidden: hiddenRecently(2000),
    });
    while (this.qualityHistory.length > 0 && now - this.qualityHistory[0]!.t > QUALITY_HISTORY_MS) {this.qualityHistory.shift();}
  }

  /** Compact worst-spike line for Alt+Q; ages are seconds before dump. */
  qualityDump(now: number): string {
    while (this.qualityHistory.length > 0 && now - this.qualityHistory[0]!.t > QUALITY_HISTORY_MS) {this.qualityHistory.shift();}
    if (this.qualityHistory.length === 0) {return 'nethist90s: n=0';}
    const spikes = this.qualityHistory
      .filter(q => q.loss >= 5 || q.gap >= 5 || q.ping >= 120 || q.jitter >= 80 || q.pongAge >= 12_000 || q.hidden || q.stall)
      .toSorted((a, b) => (b.loss * 2 + b.gap + b.jitter / 10 + b.pongAge / 1000) - (a.loss * 2 + a.gap + a.jitter / 10 + a.pongAge / 1000))
      .slice(0, 5);
    const maxLoss = Math.max(...this.qualityHistory.map(q => q.loss));
    const maxGap = Math.max(...this.qualityHistory.map(q => q.gap));
    const maxPing = Math.max(...this.qualityHistory.map(q => q.ping));
    const maxJitter = Math.max(...this.qualityHistory.map(q => q.jitter));
    const maxPongAge = Math.max(...this.qualityHistory.map(q => q.pongAge));
    let maxSilence = 0;
    for (let i = 1; i < this.qualityHistory.length; i += 1) {
      maxSilence = Math.max(maxSilence, this.qualityHistory[i]!.t - this.qualityHistory[i - 1]!.t);
    }
    const fmt = (q: QualitySample): string =>
      `-${Math.max(0, Math.round((now - q.t) / 1000))}s L${q.loss}/g${q.gap}/p${q.ping}/j${q.jitter}${q.pongAge >= 12_000 ? `/PO${Math.round(q.pongAge / 1000)}` : ''}${q.stall ? '/STALL' : ''}${q.hidden ? '/HID' : ''}`;
    return `nethist90s: n=${this.qualityHistory.length} maxL=${maxLoss} maxGap=${maxGap} maxPing=${maxPing} maxJitter=${maxJitter} maxPong=${Math.round(maxPongAge / 1000)}s silence=${Math.round(maxSilence / 1000)}s${spikes.length > 0 ? ` spikes=${spikes.map(fmt).join(' ')}` : ' spikes=none'}`;
  }

  // A disconnect leaves lastTickAt stale - the reconnect gap would count
  // as missed ticks and pin the loss meter for the whole 5s window.
  reset(): void {
    this.lastTickAt = 0;
    this.firstTickAt = 0;
    this.tickWindow.length = 0;
    this.seqWindow.length = 0;
    this.qualityHistory.length = 0;
    this.lastQualityAt = 0;
    this.pingHistory.length = 0;
    this.lastPongAt = 0;
    this.ping = 0;
  }

  jitter(): number {
    const rtts = this.pingHistory.map((p): number => p.rtt);
    if (rtts.length < 2) {return 0;}
    let sumDiff = 0;
    for (let i = 1; i < rtts.length; i += 1) {
      sumDiff += Math.abs(rtts[i]! - rtts[i - 1]!);
    }
    return Math.round(sumDiff / (rtts.length - 1));
  }
}
