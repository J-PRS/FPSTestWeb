import { describe, expect, it } from 'bun:test';
import { buildRoomInfo } from '../../src/roomInfo.ts';
import { mkRoom, twoPlayers } from './harness.ts';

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
});
