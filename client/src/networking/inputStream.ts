import { ChildLogger } from '../core/Logger.js';
import type { ClientMessage } from '../../../shared/protocol.js';

const logger = new ChildLogger('InputStream');

export type MoveInput = { forward: number; right: number; jump: number; ski: number; jet?: number; sprint?: number; status?: number };
type MoveRotation = { yaw: number; pitch: number };

/** Change-only input stream for client-side prediction. Every transmitted
 *  input edge lands in a bounded journal so a server correction can rewind
 *  to the echoed state and replay seq > its last consumed inputSeq - 
 *  CFWK-style input replay so missed packets converge instead of
 *  re-diverging. */
export class InputStream {
  private lastSentInput = '';
  private inputSeq = 0;
  // Last transmitted input payload + rotation - an inputSync resend
  // re-emits exactly this (the change-only stream's current edge).
  private lastInputState: MoveInput | null = null;
  private lastInputRotation: MoveRotation = { yaw: 0, pitch: 0 };
  private lastSentEdge: { seq: number; t: number; input: MoveInput; rotation: MoveRotation; fireAt?: number } | null = null;
  private prevSentEdge: { seq: number; t: number; input: MoveInput; rotation: MoveRotation; fireAt?: number } | null = null;
  private inputJournal: { seq: number; t: number; input: MoveInput }[] = [];
  private static readonly INPUT_JOURNAL_MAX = 128;

  /** Held input state for the volatile position frame - the superseding
   *  datagram input path: every frame carries the current held state, so
   *  on unordered/lossy lanes a dropped packet costs nothing. */
  held(): MoveInput | null { return this.lastInputState; }

  /** Current input sequence - rides inside the binary position frame so
   *  the server can order input edges against position reports. */
  get seq(): number { return this.inputSeq; }

  private journal(seq: number, input: MoveInput): void {
    this.inputJournal.push({ seq, t: performance.now(), input: Object.assign({}, input) });
    if (this.inputJournal.length > InputStream.INPUT_JOURNAL_MAX) {this.inputJournal.shift();}
  }

  sendMove(input: MoveInput, rotation: MoveRotation, send: (m: ClientMessage) => void, serverNow?: number): void {
    const key = `${input.forward},${input.right},${input.jump},${input.ski},${input.jet ?? 0},${input.sprint ?? 0},${input.status ?? 0}`;
    if (key === this.lastSentInput) {return;}
    this.lastSentInput = key;
    // Change-only stream → unordered transports can deliver stale events
    // after fresh ones; the seq lets the server drop them.
    this.inputSeq += 1;
    const seq = this.inputSeq;
    // In-packet redundancy: the previous edge rides along so a single
    // lost packet heals instantly instead of via the watchdog RTT - 
    // the server's seq gates make the double-apply a no-op on both land.
    // ageMs stamps each edge with "fired N ms before send" - the server
    // slices its tick window by real edge times, so a press+release
    // inside one tick holds for the true fraction, not ~half.
    // fireAt stamps the edge in the client's server-clock estimate: the
    // server converts via measured clock bias and jitter cancels out of
    // edge placement entirely - unlike the ageMs path, whose error is
    // per-packet transit noise. The prev copy keeps its ORIGINAL fireAt
    // (retransmission doesn't move the fire instant); ageMs still ages
    // for the fallback path.
    const tNow = performance.now();
    const fireAt = serverNow !== undefined && Number.isFinite(serverNow) ? serverNow : undefined;
    const copy = (e: NonNullable<typeof InputStream.prototype.lastSentEdge>): { seq: number; ageMs: number; fireAt?: number; input: MoveInput; rotation: MoveRotation } => ({ seq: e.seq, ageMs: tNow - e.t, fireAt: e.fireAt, input: Object.assign({}, e.input), rotation: Object.assign({}, e.rotation) });
    const prev = this.lastSentEdge ? copy(this.lastSentEdge) : undefined;
    // Depth-2 redundancy: single-loss heals off prev, but the prod census
    // (2026-12-20: thousands of edge gaps/hour) showed multi-loss bursts
    // leaking straight through - the second copy covers the two-in-a-row
    // class at a few bytes on a change-only stream.
    const prev2 = this.prevSentEdge ? copy(this.prevSentEdge) : undefined;
    this.journal(seq, input);
    this.lastInputState = Object.assign({}, input);
    this.lastInputRotation = Object.assign({}, rotation);
    this.prevSentEdge = this.lastSentEdge;
    this.lastSentEdge = { seq, t: tNow, input: Object.assign({}, input), rotation: Object.assign({}, rotation), fireAt };
    send(Object.assign({}, {seq, ageMs: 0, fireAt, input, rotation}, (prev ? { prev } : {}), (prev2 ? { prev2 } : {}), {type: 'inputMove' as const}));
  }

  /** Hard-tolerance answer: the server's consumed input watermark fell
   *  behind ours across several reports - an edge died in flight. Re-emit
   *  the current input with a fresh seq so the shadow converges. */
  resend(lastSeq: number, send: (m: ClientMessage) => void, connected: boolean): void {
    if (!this.lastInputState || !connected) {return;}
    // Watermark adoption: a fresh page rejoining inside the grace window
    // restarts inputSeq at 0 while the surviving server shadow consumed
    // hundreds - without adoption every edge is stale-dropped server-side
    // until the counter climbs past the pre-flap watermark. Adopting is a
    // no-op in the ordinary gap case (server behind), so it is safe here
    // unconditionally: seqs only need monotonic increase, gaps are fine.
    this.inputSeq = Math.max(this.inputSeq, lastSeq);
    this.inputSeq += 1;
    const seq = this.inputSeq;
    this.journal(seq, this.lastInputState);
    logger.info(`inputSync: re-emitting input at seq ${seq} (server consumed ${lastSeq})`);
    send({ type: 'inputMove', seq, fireAt: this.lastSentEdge?.fireAt, input: Object.assign({}, this.lastInputState), rotation: this.lastInputRotation });
  }

  /** Journal entries with seq > `after` - what the server hadn't consumed
   *  when it issued a correction. Also prunes consumed entries.
   *  `gapMs` (the correction's round-trip window): the journal is
   *  change-only, so the input HELD since the last edge is nowhere in
   *  it - without re-seeding it, a correction while holding steady keys
   *  finds an empty journal and hard-snaps instead of replaying. The
   *  held input is re-entered at (now - gapMs) so it governs the gap. */
  inputsAfter(after: number, gapMs = 0): { t: number; input: MoveInput }[] {
    while (this.inputJournal.length > 0 && this.inputJournal[0].seq <= after) {this.inputJournal.shift();}
    if (gapMs > 0 && this.lastInputState) {
      const gapStart = performance.now() - gapMs;
      const [first] = this.inputJournal;
      if (!first || first.t > gapStart) {
        this.inputJournal.unshift({ seq: after, t: gapStart, input: Object.assign({}, this.lastInputState) });
      }
    }
    return this.inputJournal;
  }

  dropJournal(): void {
    this.inputJournal.length = 0;
  }

  /** Reconnect epoch boundary: the journaled seqs and the change-only
   *  send state belong to the dead lane's room - kept, they'd replay
   *  wrong-room inputs into the next correction and suppress the first
   *  real inputMove edge. inputSeq stays monotonic (the new room orders
   *  on it; higher is valid, lower would drop). */
  reset(): void {
    this.lastSentInput = '';
    this.lastInputState = null;
    this.lastSentEdge = null;
    this.prevSentEdge = null;
    this.lastInputRotation = { yaw: 0, pitch: 0 };
    this.inputJournal.length = 0;
  }
}
