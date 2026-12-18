import { describe, it, expect } from 'bun:test';
import { ConnectionManager } from '../../src/ConnectionManager.ts';
import { FakeWs } from './chaos.ts';
import type { ServerWebSocket } from 'bun';
import type { WebSocketData, ServerMessage } from '../../src/types.ts';
import { setWallNow } from '../../src/wallClock.ts';

const asWs = (w: FakeWs) => w as unknown as ServerWebSocket<WebSocketData>;

describe('reclaim gap attribution', (): void => {
  it('splits evicted replay facts by durability and wire kind', (): void => {
    const cm = new ConnectionManager();
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    const hit = new Uint8Array([0x54, 0x13, 1, 2, 3]); // tag byte 0x13 => hit
    cm.broadcastBinaryReliable(hit, true);
    let wrapKinds: ReadonlyMap<string, number> | undefined;
    cm.onJournalWrap = (_dropped, kinds): void => { wrapKinds = kinds; };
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
    expect(byKind?.get('c.chat')).toBe(chunk);
    expect(wrapKinds?.get('d.hit')).toBe(1);
    expect(wrapKinds?.get('c.chat')).toBe(chunk);
  });

  it('expired volatile rows cannot crowd fresh replay facts out of the journal', (): void => {
    let now = 1_000_000;
    setWallNow(() => now);
    try {
      const cm = new ConnectionManager();
      const ws = new FakeWs('a');
      cm.register('a', asWs(ws));
      const max = ConnectionManager.JOURNAL_MAX;
      const chunk = ConnectionManager.JOURNAL_EVICT_CHUNK;
      cm.broadcast({ type: 'chat', playerId: 'x', text: 'first' } as ServerMessage);
      for (let i = 0; i < max - 1; i += 1) {
        cm.broadcast({ type: 'playerShot', id: `s${i}` } as ServerMessage);
      }
      now += 4000; // volatile journal TTL is 3s; chat remains inside its 15s cosmetic window
      let expiredKinds: ReadonlyMap<string, number> | undefined;
      cm.onJournalExpire = (_n, kinds): void => { expiredKinds = kinds; };
      for (let i = 0; i < chunk + 1; i += 1) {
        cm.broadcast({ type: 'chat', playerId: 'x', text: `fresh${i}` } as ServerMessage);
      }

      expect(cm.journalDropped).toBe(0);
      expect(cm.journalExpiredCount).toBe(max - 1);
      expect(expiredKinds?.get('v.playerShot')).toBe(max - 1);
      expect(cm.replayTo('a', asWs(ws), 0)).toBe(chunk + 2);
    } finally {
      setWallNow();
    }
  });
});
