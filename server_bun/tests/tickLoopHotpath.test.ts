import { describe, expect, it } from 'bun:test';
import { TickLoop } from '../src/TickLoop.ts';
import { wallMs } from '../src/wallClock.ts';
import { mkRoom } from './scenarios/harness.ts';

describe('TickLoop hot-path ownership', () => {
  it('authority writes refresh player position rows in place', () => {
    const room = mkRoom({ bots: 0 }, '', 1337, true);
    const p = room.players.addPlayer('human');
    room.moveSim.track(p.id, p.position, 0, { perk: p.perk });
    const loop = new TickLoop(new Map(), { tickLagMsMax: 0, tickLagMsSum: 0, tickLagSamples: 0, lastTickAt: 0 }, () => {});
    const posRow = p.position;
    const velRow = p.velocity;
    loop.tickRoomNow(room, wallMs(Date.now()));
    expect(p.position).toBe(posRow);
    expect(p.velocity).toBe(velRow);
  });
});
