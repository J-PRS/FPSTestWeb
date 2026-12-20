import { expect, test } from 'bun:test';
import { tickVitalsEcho } from '../src/tickOwnerEcho.ts';
import { SERVER_TICK_MS } from '../../shared/wire.ts';
import type { ServerMessage } from '../../shared/protocol.ts';

test('continuous vitals echo carries explicit liveness and causal tick', () => {
  const sent: ServerMessage[] = [];
  const room = {
    tickSeq: 20,
    connections: { sendToPlayer: (_id: string, msg: ServerMessage): void => { sent.push(msg); } },
  };
  const p = {
    isBot: false,
    awaitingReady: false,
    healthEchoAt: 0,
    health: 90,
    armor: 5,
    isDead: false,
    hasReceivedPosition: false,
    position: { x: 1, y: 2, z: 3 },
  };
  tickVitalsEcho(room as never, 'p', p as never, 1000);
  expect(sent).toHaveLength(1);
  // serverMs is the OUTGOING frame epoch (tickSeq+1): the echo rides the tick
  // currently being built, not the last completed one (tickHelpers outgoingTickMs).
  expect(sent[0]).toMatchObject({ type: 'yourHealth', dead: false, inWorld: false, serverMs: 21 * SERVER_TICK_MS });
});
