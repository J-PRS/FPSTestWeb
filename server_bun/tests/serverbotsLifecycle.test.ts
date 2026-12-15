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

  it('human sheep metering never mutates a bot brain output through the shared scratch row', () => {
    const room = new Room('t', null, '', resolveMapSpec({ bots: 0 }));
    room.players.addPlayer('human');
    const botOut = { dest: { x: 1, y: 2, z: 3 } };
    room.bots.sheepMeterIn.out = botOut;
    const meter = room.bots as unknown as { meterHumans(dt: number): void };
    for (let i = 0; i < 4; i += 1) {meter.meterHumans(0.05);}
    expect(botOut.dest).toEqual({ x: 1, y: 2, z: 3 });
  });
});
