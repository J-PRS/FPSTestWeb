import type { Room } from './Room.ts';

/** Per-recipient quiet-frame cadence. The counter is cumulative modulo
 *  256, never reset by sends: a lost heartbeat cannot take the proof of
 *  the empty ticks before it down with it, and the next frame's counter
 *  delta still accounts exactly for the whole sequence hole. */
export class QuietCadence {
  /** Room name -> recipient -> counter. One TickFanout serves every room,
   *  so recipient-only keys would be swept away by the next room's tick. */
  private readonly mem = new Map<string, Map<string, number>>();

  constructor(private readonly every: number) {}

  private bucket(room: Room, create = false): Map<string, number> | undefined {
    let b = this.mem.get(room.name);
    if (!b && create) {b = new Map(); this.mem.set(room.name, b);}
    return b;
  }

  /** The first frame after join/intro always sends so the receiver has a
   *  cadence baseline; after that, record-empty ticks are intentional
   *  silence until this seat's staggered heartbeat. */
  suppress(room: Room, recipientId: string, seq: number, empty: boolean, intro: boolean): boolean {
    if (!empty || intro) {return false;}
    const mem = this.bucket(room);
    const quiet = mem?.get(recipientId);
    if (quiet === undefined || mem === undefined) {return false;}
    const phase = room.wireIds.get(recipientId) ?? 0;
    if ((seq + phase) % this.every === 0) {return false;}
    mem.set(recipientId, (quiet + 1) & 0xFF);
    return true;
  }

  count(room: Room, recipientId: string): number {
    return this.bucket(room)?.get(recipientId) ?? 0;
  }

  sent(room: Room, recipientId: string): void {
    const mem = this.bucket(room, true)!;
    if (!mem.has(recipientId)) {mem.set(recipientId, 0);}
  }

  sweep(room: Room, players: ReadonlyMap<string, unknown>): void {
    const mem = this.bucket(room);
    if (!mem) {return;}
    for (const rid of mem.keys()) {if (!players.has(rid) && !room.spectators.has(rid)) {mem.delete(rid);}}
    if (mem.size === 0) {this.mem.delete(room.name);}
  }

  forgetRoom(name: string): void {
    this.mem.delete(name);
  }
}
