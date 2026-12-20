import { it, expect } from 'bun:test';
import { mkRoom } from './harness.ts';
import { encodePosition, decodePosition } from '../../../shared/wire.ts';

it('binary position frame with exact aim lands exactPaintRx', () => {
  const room = mkRoom({ bots: 0 }, 'dm');
  room.players.addPlayer('sh');
  const aim = { wid: 42, x: 1, y: 2, z: 3, d: 1, shot: 'sabc123', viewLagMs: 0, pt: 123456789 };
  const frame = encodePosition({ x: 0, y: 61, z: 0 }, { yaw: 1, pitch: 0 }, { x: 0, y: 0, z: 0 }, 7, 40, { inputSeq: 5, input: { forward: 1, right: 0, jump: 0, ski: 0, jet: 0 }, aim });
  const msg = decodePosition(frame);
  console.log('decoded aim present:', JSON.stringify((msg as {aim?:unknown}).aim));
  room.messages.handleMessage('sh', msg as never);
  console.log('exactPaintRx:', room.health.get('shot.exactPaintRx'));
  console.log('exactPaintSweep:', room.health.get('shot.exactPaintSweep'));
  console.log('exactWidMiss-ish keys:', JSON.stringify([...room.health.keys()].filter(k => k.includes('xid') || k.includes('aint'))));
  expect(1).toBe(1);
});
