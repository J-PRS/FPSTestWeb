import { describe, it, expect } from 'bun:test';
import { mkRoom, firstPlayer, freeze, seat, replica, step } from './harness.ts';
import { decodeTickFrame, WIRE_TICK_V5 } from '../../../shared/wire.ts';
import { TickFanout, type FanoutMetrics } from '../../src/tickRecords.ts';
import { wallNow } from '../../src/wallClock.ts';

const metrics = (): FanoutMetrics => ({
  recordsBuilt: 0, recordsSuppressed: 0, recordsIdleReaped: 0,
  recordsSent: 0, recordsTierSkipped: 0, recordsStopped: 0, bytesSent: 0,
  tickFramesDropped: 0, tickFramesHeld: 0, recordsCapped: 0,
  recordsAimPromoted: 0, recordsScanned: 0, scanNs: 0, frameNs: 0,
});

const mkFanout = (m: FanoutMetrics): TickFanout =>
  new TickFanout(m, (r, pid, reason) => r.removePlayerCompletely(pid, reason, () => undefined));

describe('scenario: quiet tick heartbeat', () => {
  it('a record-empty seat gets a heartbeat cadence, with quiet gaps explicit on the wire', () => {
    const room = mkRoom({ bots: 1 });
    const p = firstPlayer(room);
    seat(room, p.id);
    freeze(room, p.id, { x: 0, y: 31, z: 0 });
    const m = metrics();
    const fanout = mkFanout(m);
    const frames: { seq: number; quiet: number; count: number; v5: boolean }[] = [];
    const prevSend = room.connections.sendBinaryToPlayer;
    room.connections.sendBinaryToPlayer = (pid: string, data: Uint8Array) => {
      const f = decodeTickFrame(data);
      if (f && pid === p.id) {frames.push({ seq: f.tickSeq, quiet: f.quiet, count: f.count, v5: data[1] === WIRE_TICK_V5 });}
      return 'sent';
    };

    const players = room.players.getAllPlayers();
    for (let i = 0; i < 20; i += 1) {
      room.tickSeq += 1;
      fanout.fanoutRecords(room, players, fanout.buildRecords(room, players, wallNow()));
    }

    expect(frames.length).toBeGreaterThanOrEqual(3);
    expect(frames.length).toBeLessThanOrEqual(6);
    for (let i = 1; i < frames.length; i += 1) {
      const gap = frames[i]!.seq - frames[i - 1]!.seq - 1;
      const quietDelta = (frames[i]!.quiet - frames[i - 1]!.quiet + 256) % 256;
      expect(quietDelta).toBe(gap);
      expect(frames[i]!.v5).toBe(true);
    }
    room.connections.sendBinaryToPlayer = prevSend;
  });

  it('keeps per-room quiet cadence alive when one fanout serves many rooms', () => {
    const roomA = mkRoom({ bots: 0 });
    const roomB = mkRoom({ bots: 0 });
    (roomA as { name: string }).name = 'quiet-a-room';
    (roomB as { name: string }).name = 'quiet-b-room';
    const pa = roomA.players.addPlayer('quiet-a');
    const pb = roomB.players.addPlayer('quiet-b');
    seat(roomA, pa.id);
    seat(roomB, pb.id);
    const fanout = mkFanout(metrics());
    const framesA: number[] = [];
    const framesB: number[] = [];
    roomA.connections.sendBinaryToPlayer = (pid: string, data: Uint8Array) => {
      const f = decodeTickFrame(data);
      if (f && pid === pa.id) {framesA.push(f.tickSeq);}
      return 'sent';
    };
    roomB.connections.sendBinaryToPlayer = (pid: string, data: Uint8Array) => {
      const f = decodeTickFrame(data);
      if (f && pid === pb.id) {framesB.push(f.tickSeq);}
      return 'sent';
    };

    const playersA = roomA.players.getAllPlayers();
    const playersB = roomB.players.getAllPlayers();
    for (let i = 0; i < 20; i += 1) {
      roomA.tickSeq += 1;
      roomB.tickSeq += 1;
      fanout.fanoutRecords(roomA, playersA, fanout.buildRecords(roomA, playersA, wallNow()));
      fanout.fanoutRecords(roomB, playersB, fanout.buildRecords(roomB, playersB, wallNow()));
    }

    expect(framesA.length).toBeLessThanOrEqual(6);
    expect(framesB.length).toBeLessThanOrEqual(6);
    expect(framesA.length).toBeGreaterThanOrEqual(3);
    expect(framesB.length).toBeGreaterThanOrEqual(3);
  });

  it('a stateHash replica stays converged across quiet heartbeat gaps', () => {
    const room = mkRoom({ bots: 2 });
    for (const p of room.players.getAllPlayers().values()) {
      freeze(room, p.id, { x: 0, y: 31, z: 0 });
    }
    const rep = replica(room);
    const frames: { seq: number; quiet: number }[] = [];
    const replicaSend = room.connections.sendBinaryToPlayer;
    room.connections.sendBinaryToPlayer = (pid: string, data: Uint8Array) => {
      const f = decodeTickFrame(data);
      if (f && pid === '__replica__') {frames.push({ seq: f.tickSeq, quiet: f.quiet });}
      return replicaSend(pid, data);
    };

    step(room, 20);

    const quietGaps = frames.filter((f, i) => i > 0 && f.seq - frames[i - 1]!.seq > 1 && f.quiet > 0);
    expect(quietGaps.length).toBeGreaterThan(0);
    expect(rep.diff()).toEqual([]);
    expect(rep.hash()).toBe(rep.roomHash());
    rep.detach();
  });
});
