import { describe, expect, it } from 'bun:test';
import { buildRoomInfo } from '../../src/roomInfo.ts';
import { mkRoom, seat, twoPlayers } from './harness.ts';
import { TickFanout, type FanoutMetrics } from '../../src/tickRecords.ts';
import { wallNow } from '../../src/wallClock.ts';

describe('scenario: tickNack recovery', (): void => {
  it('scopes full-record recovery to the requesting player seat', (): void => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    room.tickSeq = 100;
    const info = buildRoomInfo(room, 'test');

    expect(info.nackFor?.(a.id)).toBe(true);
    expect(room.introPlayers.get(a.id)).toBe(100);
    expect(room.introPlayers.has(b.id)).toBe(false);

    room.tickSeq = 110;
    expect(info.nackFor?.(a.id)).toBe(true);
    expect(room.introPlayers.get(a.id)).toBe(100);

    room.tickSeq = 121;
    expect(info.nackFor?.(a.id)).toBe(true);
    expect(room.introPlayers.get(a.id)).toBe(121);
  });

  it('keeps recovery backup bounded to full keyframes', (): void => {
    const room = mkRoom({ bots: 2 });
    const [a] = twoPlayers(room);
    seat(room, a.id);
    room.tickSeq = 100;
    room.markIntro(a.id);

    const metrics: FanoutMetrics = {
      recordsBuilt: 0, recordsSuppressed: 0, recordsIdleReaped: 0,
      recordsSent: 0, recordsTierSkipped: 0, recordsStopped: 0, bytesSent: 0, tickFramesDropped: 0, tickFramesHeld: 0, recordsCapped: 0, recordsAimPromoted: 0, recordsScanned: 0, scanNs: 0, frameNs: 0,
    };
    const fanout = new TickFanout(metrics, (r, pid, reason) => r.removePlayerCompletely(pid, reason, () => undefined));
    const forced: boolean[] = [];
    const volatileCopied: boolean[] = [];
    room.connections.sendBinaryToPlayer = (_pid: string, _data: Uint8Array, _frameStable = false, forceReliable = false, volatileCopy = false): 'sent' => {
      forced.push(forceReliable);
      volatileCopied.push(volatileCopy);
      return 'sent';
    };
    const players = room.players.getAllPlayers();
    for (let i = 0; i < 5; i += 1) {
      room.tickSeq += 1;
      players.get(a.id)!.position.x += 1;
      fanout.fanoutRecords(room, players, fanout.buildRecords(room, players, wallNow()));
    }
    expect(forced.slice(0, 5)).toEqual([true, true, false, false, false]);
    expect(metrics.recoveryReliable).toBe(2);

    // A repeat nack inside the same intro window must not wait out the
    // loss burst on datagrams: its next full frame gets one reliable ride.
    forced.length = 0;
    volatileCopied.length = 0;
    buildRoomInfo(room, 'test').nackFor?.(a.id);
    expect(room.tickRecovery.get(a.id)).toBe(106);
    room.tickSeq += 1;
    players.get(a.id)!.position.x += 1;
    fanout.fanoutRecords(room, players, fanout.buildRecords(room, players, wallNow()));
    expect(forced[0]).toBe(true);
    expect(volatileCopied[0]).toBe(true);
    expect(metrics.recoveryReliable).toBe(3);

    // Ordinary following deltas must stay volatile-only: copying them
    // beside the reliable lane doubles egress and can overtake the reseed
    // whose basis they need.
    room.tickSeq += 1;
    players.get(a.id)!.position.x += 1;
    fanout.fanoutRecords(room, players, fanout.buildRecords(room, players, wallNow()));
    expect(forced[1]).toBe(false);
    expect(volatileCopied[1]).toBe(false);
  });
});
