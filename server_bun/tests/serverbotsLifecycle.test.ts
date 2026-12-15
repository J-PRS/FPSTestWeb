import { describe, expect, it } from 'bun:test';
import { Room } from '../src/Room.ts';
import { resolveMapSpec } from '../../shared/mapSpec.ts';

describe('ServerBots lifecycle rows', () => {
  it('refreshes lastValid rows in place instead of replacing them per tick', () => {
    const room = new Room('t', null, '', resolveMapSpec({ bots: 1 }));
    const p = room.players.getPlayer('BOT-VEKTOR-01')!;
    for (let i = 0; i < 3; i += 1) {room.bots.tick(0.05);}
    const posRow = p.lastValidPosition;
    const velRow = p.lastValidVelocity;
    p.position.x += 3;
    p.velocity.z += 2;
    room.bots.tick(0.05);
    expect(p.lastValidPosition).toBe(posRow);
    expect(p.lastValidVelocity).toBe(velRow);
    expect(p.lastValidPosition.x).toBe(p.position.x);
    expect(p.lastValidVelocity.z).toBe(p.velocity.z);
  });
});
