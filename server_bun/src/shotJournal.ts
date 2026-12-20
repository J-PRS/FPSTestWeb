/** Shot journal: the shotId dedupe ledger. Every spawned or refused shot
 *  nonce is recorded per player so resync/reclaim replays no-op instead of
 *  re-arriving as second shells or re-heating cadence windows. Extracted
 *  from CombatHandler 2026-12-20 (size watch) - behavior identical, plus
 *  the player-drop cleanup the inline version never had (departed players
 *  leaked their entries for the room's life). */

export class ShotJournal {
  /** Resync replays ride the whole journal - >5s hidden gaps are normal. */
  static readonly DEDUPE_MS = 10_000;
  private static readonly CAP = 64;
  private seen = new Map<string, Map<string, number>>();

  /** Record a shot nonce, trimming stale entries and capping the row. */
  note(playerId: string, shotId: string | undefined, now: number): void {
    if (!shotId) {return;}
    let seen = this.seen.get(playerId);
    if (!seen) {seen = new Map(); this.seen.set(playerId, seen);}
    for (const [k, t] of seen) {if (now - t >= ShotJournal.DEDUPE_MS) {seen.delete(k);}}
    seen.set(shotId, now);
    if (seen.size > ShotJournal.CAP) {seen.delete(seen.keys().next().value!);}
  }

  /** Record without trimming - the reject path must never drop a live
   *  nonce while logging a refusal (the replay of a REFUSED pull must
   *  no-op too). */
  noteRejected(playerId: string, shotId: string, now: number): void {
    let seen = this.seen.get(playerId);
    if (!seen) {seen = new Map(); this.seen.set(playerId, seen);}
    if (!seen.has(shotId)) {seen.set(shotId, now);}
  }

  /** True when this nonce already spawned inside the dedupe window. */
  dup(playerId: string, shotId: string | undefined, now: number): boolean {
    if (!shotId) {return false;}
    const seenAt = this.seen.get(playerId)?.get(shotId);
    return seenAt !== undefined && now - seenAt < ShotJournal.DEDUPE_MS;
  }

  dropPlayer(playerId: string): void {
    this.seen.delete(playerId);
  }
}
