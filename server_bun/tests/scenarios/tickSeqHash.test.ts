import { wallMs } from '../../src/wallClock.ts';
import { describe, expect, it } from 'bun:test';
import { TickLoop } from '../../src/TickLoop.ts';
import { mkRoom, freeze, seat } from './harness.ts';
import type { ServerMessage } from '../../../shared/protocol.ts';
import type { Room } from '../../src/Room.ts';

// Regression: the state-hash broadcast once did `room.tickSeq++` to tag
// itself, consuming a sequence number no sim tick owned. The hash is a
// canonical sim-state stamp: it tags the current room tick and must not
// advance the sequence itself, even when quiet-frame suppression means
// that tick intentionally shipped no binary frame.
describe('scenario: state hash tags, never consumes, tickSeq', () => {
  it('hash broadcasts tag the current sim tick without consuming sequence', () => {
    const room = mkRoom({ bots: 1 });
    const [bot] = [...room.players.getAllPlayers().values()];
    seat(room, bot!.id);
    freeze(room, bot!.id, { x: 0, y: 60, z: 0 });
    room.connections.sendBinaryToPlayer = () => 'sent' as const;
    const sent: ServerMessage[] = [];
    room.connections.broadcast = (m) => { sent.push(m); };

    const loop = new TickLoop(new Map([['t', room]]), { tickLagMsMax: 0, tickLagMsSum: 0, tickLagSamples: 0, lastTickAt: 0 }, () => {});
    const broadcastHash = () => (loop as unknown as { broadcastStateHash: (r: Room) => void }).broadcastStateHash(room);

    const seq0 = room.tickSeq;
    loop.tickRoomNow(room, wallMs(Date.now()));
    loop.tickRoomNow(room, wallMs(Date.now() + 50));
    const beforeFirstHash = room.tickSeq;
    broadcastHash();
    expect(room.tickSeq).toBe(beforeFirstHash);
    loop.tickRoomNow(room, wallMs(Date.now() + 100));
    const beforeSecondHash = room.tickSeq;
    broadcastHash();
    expect(room.tickSeq).toBe(beforeSecondHash);

    const hashes = sent.filter((m) => m.type === 'stateHash') as Extract<ServerMessage, { type: 'stateHash' }>[];
    expect(hashes.length).toBe(2);
    expect(room.tickSeq - seq0).toBe(3);
    expect(hashes[0]!.tick).toBe(seq0 + 2);
    expect(hashes[1]!.tick).toBe(seq0 + 3);
    expect(hashes[0]!.hashV2).toBeTruthy();
    expect(hashes[0]!.hashV3).toBeTruthy();
    expect(hashes[0]!.hashV3).not.toBe(hashes[0]!.hashV2);
    expect(hashes[0]!.hashV3).not.toBe(hashes[0]!.hash);
  });
});
