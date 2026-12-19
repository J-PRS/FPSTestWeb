import { describe, expect, it } from 'bun:test';
import { SERVER_TICK_MS } from '../../shared/wire.ts';
import { buildRoomInfo } from '../src/roomInfo.ts';
import { mkRoom } from './scenarios/harness.ts';

describe('tick epoch stamping', () => {
  it('causal edges name the outgoing frame boundary', () => {
    const room = mkRoom({ bots: 0 });
    room.tickSeq = 7;
    // TickLoop builds frame 8 while tickSeq is still 7, then increments
    // immediately before fanout. A hit stamped during that integration
    // must carry 8*tick, not the pre-increment counter one frame behind.
    expect(buildRoomInfo(room, 't').tickMsOf?.()).toBe(8 * SERVER_TICK_MS);
  });
});
