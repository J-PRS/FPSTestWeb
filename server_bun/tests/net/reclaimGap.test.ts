import { describe, it, expect } from 'bun:test';
import { ConnectionManager } from '../../src/ConnectionManager.ts';
import { FakeWs } from './chaos.ts';
import type { ServerWebSocket } from 'bun';
import type { WebSocketData, ServerMessage } from '../../src/types.ts';

const asWs = (w: FakeWs) => w as unknown as ServerWebSocket<WebSocketData>;

describe('reclaim gap attribution', (): void => {
  it('splits evicted replay facts by durability and wire kind', (): void => {
    const cm = new ConnectionManager();
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    const hit = new Uint8Array([0x54, 0x13, 1, 2, 3]); // tag byte 0x13 => hit
    cm.broadcastBinaryReliable(hit, true);
    const max = ConnectionManager.JOURNAL_MAX;
    const chunk = ConnectionManager.JOURNAL_EVICT_CHUNK;
    for (let i = 0; i < max + chunk + 1; i += 1) {
      cm.broadcast({ type: 'chat', playerId: 'x', text: `${i}` } as ServerMessage);
    }

    let gap = -1;
    let byKind: ReadonlyMap<string, number> | undefined;
    cm.onReclaimGap = (_pid, missed, kinds): void => { gap = missed; byKind = kinds; };
    cm.replayTo('a', asWs(ws), 0);

    const dropped = chunk + 1;
    expect(gap).toBe(dropped);
    expect(byKind?.get('d.hit')).toBe(1);
    expect(byKind?.get('d.chat')).toBe(chunk);
  });
});
