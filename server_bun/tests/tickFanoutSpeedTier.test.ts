import { describe, expect, it } from 'bun:test';
import { firstPlayer, mkRoom, pin, seat } from './scenarios/harness.ts';
import { TickFanout, type FanoutMetrics } from '../src/tickRecords.ts';
import type { TickRecord } from '../src/tickHelpers.ts';
import { wallNow } from '../src/wallClock.ts';

const metrics = (): FanoutMetrics => ({
  recordsBuilt: 0, recordsSuppressed: 0, recordsIdleReaped: 0,
  recordsSent: 0, recordsTierSkipped: 0, recordsStopped: 0, bytesSent: 0,
  tickFramesDropped: 0, tickFramesHeld: 0, recordsCapped: 0,
  recordsAimPromoted: 0, recordsScanned: 0, scanNs: 0, frameNs: 0,
});

describe('tick fanout travel tier cache', () => {
  it('derives speed cadence once per record build and clears it when slow', () => {
    const room = mkRoom({ bots: 1 });
    const p = firstPlayer(room);
    seat(room, p.id);
    pin(room, p.id, { x: 0, y: 31, z: 0 });
    const fanout = new TickFanout(metrics(), (r, pid, reason) => r.removePlayerCompletely(pid, reason, () => undefined));

    p.velocity.x = 30;
    let rec = fanout.buildRecords(room, room.players.getAllPlayers(), wallNow()).find((r) => r.playerId === p.id);
    expect(rec?.spd).toBeCloseTo(30);
    expect(rec?.speedTier).toBe(3);

    p.velocity.x = 5;
    p.position.z += 1; // break the suppression window; speed is the variable under test
    rec = fanout.buildRecords(room, room.players.getAllPlayers(), wallNow()).find((r) => r.playerId === p.id);
    expect(rec?.spd).toBe(0);
    expect(rec?.speedTier).toBe(Infinity);
  });

  it('keeps missing and high wireIds in distinct tier-memory slots', () => {
    const fanout = new TickFanout(metrics(), (r, pid, reason) => r.removePlayerCompletely(pid, reason, () => undefined));
    const priv = fanout as unknown as {
      recordTier(c: { tiers: number[] }, r: TickRecord, dSq: number, mem: number | undefined, aimed: boolean): number;
    };
    const c: { tiers: number[] } = { tiers: [] };
    const slow = { speedTier: Infinity } as TickRecord;
    expect(priv.recordTier(c, slow, 400_000, undefined, false)).toBe(8);
    expect(c.tiers[0]).toBe(8); // undefined wireIds share the reserved zero slot
    expect(priv.recordTier(c, { ...slow, wireId: 65_535 }, 400_000, undefined, false)).toBe(8);
    expect(c.tiers[65_535]).toBe(8);
    expect(c.tiers[1]).toBeUndefined();
  });
});
