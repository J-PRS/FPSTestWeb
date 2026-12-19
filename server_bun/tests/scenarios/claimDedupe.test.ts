import { describe, expect, it } from 'bun:test';
import type { ServerMessage } from '../../../shared/protocol.ts';
import { mkRoom, firstPlayer, pin } from './harness.ts';

// Post-reclaim intent replay resends the same stamped claim verbatim.
// (type, claimSeq) dedupe must replay the ORIGINAL verdict without
// re-applying the effect - a resent deploy can't double-plant or
// double-charge the belt.

describe('claimSeq dedupe (post-reclaim replay)', () => {
  it('the same deploy claim applies once and re-acks identically', () => {
    const room = mkRoom({}, 'dm');
    room.players.addPlayer('p1', 'alpha', 'none', 'medium');
    const p = firstPlayer(room);
    pin(room, 'p1', { x: 0, y: 31, z: 0 });
    p.beltCharges = 10;
    const sent: ServerMessage[] = [];
    room.connections.register('p1', {
      readyState: 1,
      send: (d: string | ArrayBuffer | Uint8Array) => { sent.push(JSON.parse(d as string) as ServerMessage); return 0; },
    } as never);
    const claim = { type: 'deploy', kind: 'mine', position: { x: 1, y: 31, z: 0 }, claimSeq: 7 } as never;
    room.messages.handleMessage('p1', claim);
    const minesAfterFirst = sent.filter((m) => m.type === 'deploySpawn').length;
    const beltAfterFirst = p.beltCharges;
    room.messages.handleMessage('p1', claim); // verbatim replay - same seq
    const acks = sent.filter((m) => m.type === 'claimAck');
    expect(minesAfterFirst).toBe(1);
    expect(sent.filter((m) => m.type === 'deploySpawn').length).toBe(1); // no second plant
    expect(p.beltCharges).toBe(beltAfterFirst); // no second charge
    expect(acks.length).toBe(2); // the replay re-acks the stored verdict
    expect((acks[1] as { ok?: boolean }).ok).toBe((acks[0] as { ok?: boolean }).ok);
  });

  it('deploy accept ack carries the minted entity id, replayed identically', () => {
    const room = mkRoom({}, 'dm');
    room.players.addPlayer('p1', 'alpha', 'none', 'medium');
    const p = firstPlayer(room);
    pin(room, 'p1', { x: 0, y: 31, z: 0 });
    p.beltCharges = 10;
    const sent: ServerMessage[] = [];
    room.connections.register('p1', {
      readyState: 1,
      send: (d: string | ArrayBuffer | Uint8Array) => { sent.push(JSON.parse(d as string) as ServerMessage); return 0; },
    } as never);
    const claim = { type: 'deploy', kind: 'invstation', position: { x: 2, y: 31, z: 0 }, claimSeq: 11 } as never;
    room.messages.handleMessage('p1', claim);
    room.messages.handleMessage('p1', claim); // replay
    const acks = sent.filter((m) => m.type === 'claimAck') as { ok: boolean; eid?: number }[];
    const spawn = sent.find((m) => m.type === 'deploySpawn') as { id?: number } | undefined;
    expect(acks.length).toBe(2);
    expect(acks[0]!.ok).toBe(true);
    expect(typeof acks[0]!.eid).toBe('number');
    expect(acks[0]!.eid).toBe(spawn?.id); // verdict id IS the broadcast entity
    expect(acks[1]!.eid).toBe(acks[0]!.eid); // replay carries the same id
  });

  it('a plant lands no matter how far the pod sailed from the thrower', () => {
    const room = mkRoom({}, 'dm');
    room.players.addPlayer('p1', 'alpha', 'none', 'medium');
    const p = firstPlayer(room);
    pin(room, 'p1', { x: 0, y: 31, z: 0 });
    p.beltCharges = 10;
    const sent: ServerMessage[] = [];
    room.connections.register('p1', {
      readyState: 1,
      send: (d: string | ArrayBuffer | Uint8Array) => { sent.push(JSON.parse(d as string) as ServerMessage); return 0; },
    } as never);
    // The pod physically flies - a downhill sail plus the thrower skiing
    // away during flight puts the seat far past any honest fixed radius.
    room.messages.handleMessage('p1', { type: 'deploy', kind: 'invstation', position: { x: 120, y: 31, z: 0 }, claimSeq: 12 } as never);
    const ack = sent.find((m) => m.type === 'claimAck') as { ok: boolean; reason?: string } | undefined;
    expect(ack?.ok).toBe(true);
  });
});
