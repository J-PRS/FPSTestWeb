import type { ClientMessage } from './types.ts';

export type ShotMsg = Extract<ClientMessage, { type: 'shotFired' }>;

export interface OrderState {
  next: number;
  pending: Map<number, { msg: ShotMsg; firstAt: number }>;
}

export interface ShotOrderHost {
  hb(key: string): void;
  reject(playerId: string, kind: string, reason: string, targetId?: string, weaponType?: number, shotId?: string): void;
  shotDup(playerId: string, shotId: string | undefined, now: number): boolean;
  processNow(playerId: string, msg: ShotMsg): void;
}

/** Causal shot ordering per player+weapon. The first stamped pull a
 *  connection shows us is the stream start - an inversion before that is
 *  unknowable - but sustained fire self-orders after it. Held claims are
 *  driven by the client's ordinary shot resends: after the wait budget the
 *  successor is admitted rather than eaten, and a late predecessor recovered
 *  by the resend ledger processes too (WYSIWYG non-negotiable: a shell that
 *  never exists is worse than backward pool bookkeeping). Exact duplicates
 *  still drop. Extracted from CombatHandler 2026-12-20 - pure move. */
export class ShotOrderGates {
  static readonly WAIT_MS = 400;
  static readonly PENDING_CAP = 8;

  private states = new Map<string, OrderState>();

  constructor(private readonly host: ShotOrderHost) {}

  dropPlayer(playerId: string): void {
    // Map iteration tolerates deleting the current key - no snapshot needed.
    for (const key of this.states.keys()) {
      if (key.startsWith(`${playerId}:`)) {this.states.delete(key);}
    }
  }

  gate(playerId: string, msg: ShotMsg, now: number): { st: OrderState; process: boolean } | undefined {
    const seq = msg.shotSeq;
    if (seq === undefined || !Number.isSafeInteger(seq) || seq <= 0) {return undefined;}
    if (!msg.shotId) {return undefined;} // no resend driver - holding it could deadlock the stream
    const key = `${playerId}:${msg.weaponType ?? -1}`;
    let st = this.states.get(key);
    if (!st) {
      st = { next: seq, pending: new Map() };
      this.states.set(key, st);
    }
    if (seq === st.next) {return { st, process: true };}
    if (seq < st.next) {
      // Late predecessor recovered by the resend ledger: a shot that never
      // processed is admitted rather than eaten - the pool bookkeeping
      // noise of a backward debit is nothing next to a shell that never
      // exists (WYSIWYG non-negotiable). Exact duplicates still drop.
      if (this.host.shotDup(playerId, msg.shotId, now) || msg.shotId === undefined) {return { st, process: false };}
      this.host.hb('shot.orderStaleAdmit');
      return { st, process: true };
    }
    const held = st.pending.get(seq);
    if (held) {
      if (now - held.firstAt < ShotOrderGates.WAIT_MS) {return { st, process: false };}
      st.pending.delete(seq);
      this.host.hb('shot.orderTimeoutAdmit');
      return { st, process: true };
    }
    if (st.pending.size >= ShotOrderGates.PENDING_CAP) {
      st.next = seq + 1;
      this.host.hb('drop.shotOrderCap');
      this.host.reject(playerId, 'Shot', 'order backlog', undefined, msg.weaponType, msg.shotId);
      return { st, process: false };
    }
    st.pending.set(seq, { msg, firstAt: now });
    this.host.hb('shot.orderHeld');
    return { st, process: false };
  }

  flush(playerId: string, st: OrderState): void {
    for (;;) {
      const held = st.pending.get(st.next);
      if (!held) {return;}
      st.pending.delete(st.next);
      st.next += 1;
      // Recovery success: this shot adjudicated only because the gate
      // held it through the disorder - the census separates these from
      // first-try arrivals (audit gap 2026-12-20).
      this.host.hb('shot.orderRecovered');
      this.host.processNow(playerId, held.msg);
    }
  }
}
