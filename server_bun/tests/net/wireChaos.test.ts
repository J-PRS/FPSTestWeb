/**
 * Wire-layer chaos suite - ConnectionManager's journal/reclaim/drown
 * contract exercised directly. These are the pieces a CS/OW-grade
 * netcode suite must pin: replay completeness on reconnect, addressing
 * across replay, journal eviction visibility, backpressure policy, and
 * slow-client drain.
 */

import { describe, it, expect } from 'bun:test';
import { ConnectionManager } from '../../src/ConnectionManager.ts';
import { encodeBatch, evScratch, iterBatch, MAGIC, WIRE_TICK, WIRE_PROJSPAWN, WIRE_PROJGONE, WIRE_PROJBOUNCE, WIRE_HIT, decodeWireJson } from '../../../shared/wire.ts';
import { FakeWs } from './chaos.ts';
import type { ServerWebSocket } from 'bun';
import type { WebSocketData, ServerMessage } from '../../src/types.ts';

const asWs = (w: FakeWs) => w as unknown as ServerWebSocket<WebSocketData>;

class SubscribingFakeWs extends FakeWs {
  subscriptions = new Set<string>();
  subscribe(topic: string): void { this.subscriptions.add(topic); }
  unsubscribe(topic: string): void { this.subscriptions.delete(topic); }
}

const evOf = (data: string | Uint8Array): number =>
  (JSON.parse(data as string) as { ev: number }).ev;
const typeOf = (data: string | Uint8Array): string =>
  (JSON.parse(data as string) as { type: string }).type;

describe('netcode chaos: wire layer', () => {
  it('reclaim replays exactly the missed seqs, in order', () => {
    const cm = new ConnectionManager();
    // Frames fly while nobody's connected - a dead socket's whole world.
    for (let i = 0; i < 20; i++) {cm.broadcast({ type: 'chat', playerId: 'x', text: `m${i}` } as ServerMessage);}
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    const replayed = cm.replayTo('a', asWs(ws), 10);
    expect(replayed).toBe(10);
    const seqs = ws.sentRaw.map(evOf);
    for (let i = 0; i < seqs.length; i++) {expect(seqs[i]).toBe(11 + i);}
    expect(cm.reclaimGap).toBe(0);
  });

  it('dead-lane nudges and superseding world pictures do not replay into the replacement lane', () => {
    const cm = new ConnectionManager();
    for (const type of ['uplinkStall', 'intel', 'projRoster', 'snapshot', 'ballRoster', 'crawlRoster', 'pickupRoster']) {
      cm.broadcast({ type } as ServerMessage);
    }
    cm.broadcast({ type: 'chat', playerId: 'x', text: 'truth' } as ServerMessage);
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    cm.replayTo('a', asWs(ws), 0);
    expect(ws.sentRaw.map(typeOf)).toEqual(['chat']);
  });

  it('addressed frames replay only to their audience', () => {
    const cm = new ConnectionManager();
    cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: 'for-a' } as ServerMessage);
    cm.sendToPlayer('b', { type: 'chat', playerId: 'x', text: 'for-b' } as ServerMessage);
    cm.broadcast({ type: 'chat', playerId: 'x', text: 'for-all' } as ServerMessage);
    cm.broadcast({ type: 'chat', playerId: 'x', text: 'not-for-a' } as ServerMessage, 'a');

    const wsA = new FakeWs('a'), wsB = new FakeWs('b');
    cm.register('a', asWs(wsA)); cm.register('b', asWs(wsB));
    cm.replayTo('a', asWs(wsA), 0);
    cm.replayTo('b', asWs(wsB), 0);

    const aTypes = wsA.sentRaw.map(d => (JSON.parse(d as string) as { text: string }).text);
    const bTypes = wsB.sentRaw.map(d => (JSON.parse(d as string) as { text: string }).text);
    expect(aTypes).toEqual(['for-a', 'for-all']);          // exclude honored, other's only hidden
    expect(bTypes).toEqual(['for-b', 'for-all', 'not-for-a']);
  });

});

describe('netcode chaos: unicast publish lane', () => {
  it('unicast publish treats the nonzero owning listener as authoritative', () => {
    const cm = new ConnectionManager();
    cm.setTopic('room');
    const miss = (): number => 0;
    const owner = (): number => -1; // queued under backpressure - still not a drop
    ConnectionManager.publishFns.add(miss);
    ConnectionManager.publishFns.add(owner);
    try {
      const ws = new SubscribingFakeWs('a');
      cm.register('a', asWs(ws));
      cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: 'multi-listener' } as ServerMessage);
      expect(ws.closed).toBeNull();
      cm.unregister('a');
    } finally {
      ConnectionManager.publishFns.delete(miss);
      ConnectionManager.publishFns.delete(owner);
    }
  });

  it('re-registering a seat mints a fresh unicast topic', () => {
    const cm = new ConnectionManager();
    cm.setTopic('room');
    const calls: string[] = [];
    const pub = (topic: string): number => {
      calls.push(topic);
      return 1;
    };
    ConnectionManager.publishFns.add(pub);
    try {
      const oldSock = new SubscribingFakeWs('a');
      const newSock = new SubscribingFakeWs('a');
      cm.register('a', asWs(oldSock));
      const oldTopic = [...oldSock.subscriptions].find((t) => t !== 'room');
      cm.register('a', asWs(newSock));
      const newTopic = [...newSock.subscriptions].find((t) => t !== 'room');
      expect(newTopic).not.toBe(oldTopic);
      cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: 'new-owner-only' } as ServerMessage);
      expect(calls).toEqual([newTopic!]);
    } finally {
      ConnectionManager.publishFns.delete(pub);
    }
  });

  it('per-player sends prefer the socket unicast topic over ws.send', () => {
    const cm = new ConnectionManager();
    cm.setTopic('room');
    const calls: { topic: string; data: string | Uint8Array }[] = [];
    const pub = (topic: string, data: string | Uint8Array): number => {
      calls.push({ topic, data });
      return 1;
    };
    ConnectionManager.publishFns.add(pub);
    try {
      const ws = new SubscribingFakeWs('a');
      cm.register('a', asWs(ws));
      const unicast = [...ws.subscriptions].find((t) => t !== 'room')!;
      cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: 'fast-lane' } as ServerMessage);
      expect(calls.length).toBe(1);
      expect(calls[0]!.topic).toBe(unicast);
      expect(ws.sentRaw.length).toBe(0);
      cm.unregister('a');
      expect(ws.subscriptions.has(unicast!)).toBe(false);
    } finally {
      ConnectionManager.publishFns.delete(pub);
    }
  });

});

describe('netcode chaos: frame aliasing + journal replay', () => {
  it('queued tick frames do not alias across recipients (frameArena contract)', () => {
    // Regression: encodeTickFrame once shared ONE arena - recipient A's
    // queued view was clobbered by recipient B's encode mid-collect, so
    // every conn's batch carried the last-encoded frame. Per-conn arenas
    // must keep each queued view intact until flush.
    const cm = new ConnectionManager();
    const wsA = new FakeWs('a'), wsB = new FakeWs('b');
    cm.register('a', asWs(wsA)); cm.register('b', asWs(wsB));
    cm.beginCollect();
    const arenaA = cm.frameArenaFor('a');
    const arenaB = cm.frameArenaFor('b');
    expect(arenaA).not.toBe(arenaB);
    const frameA = new Uint8Array(arenaA.buf, 0, 8).fill(0xAA);
    const frameB = new Uint8Array(arenaB.buf, 0, 8).fill(0xBB);
    cm.sendBinaryToPlayer('a', frameA);
    cm.sendBinaryToPlayer('b', frameB);
    cm.flushOutboxes();
    const aFirst = wsA.sentRaw[0] as Uint8Array;
    const bFirst = wsB.sentRaw[0] as Uint8Array;
    expect(aFirst[0]).toBe(0xAA);
    expect(bFirst[0]).toBe(0xBB);
  });

  it('volatile-capable sockets bypass tick batching before the outbox', () => {
    const cm = new ConnectionManager();
    class VolatileWs extends FakeWs {
      volatile: Uint8Array[] = [];
      sendVolatile(frame: Uint8Array): boolean { this.volatile.push(frame); return true; }
    }
    const ws = new VolatileWs('a');
    cm.register('a', asWs(ws));
    cm.beginCollect();
    const frame = new Uint8Array([0x54, 0x1B, 1, 2, 3]);
    expect(cm.sendBinaryToPlayer('a', frame)).toBe('sent');
    cm.flushOutboxes();
    expect(ws.volatile.length).toBe(1);
    expect(ws.volatile[0]).toBe(frame);
    expect(ws.sentRaw.length).toBe(0);
  });

  it('ordinary degraded deltas stay reliable-only so they cannot overtake the reseed', () => {
    const cm = new ConnectionManager();
    class VolatileWs extends FakeWs {
      volatile: Uint8Array[] = [];
      reliableBin: Uint8Array[] = [];
      sendVolatile(frame: Uint8Array): boolean { this.volatile.push(frame); return true; }
      sendReliableBinary(frame: Uint8Array): boolean { this.reliableBin.push(frame); return true; }
    }
    const ws = new VolatileWs('a');
    cm.register('a', asWs(ws));
    const frame = new Uint8Array([0x54, 0x1B, 1, 2, 3]);
    expect(cm.sendBinaryToPlayer('a', frame, true, true)).toBe('sent');
    expect(ws.volatile.length).toBe(0);
    expect(ws.reliableBin).toEqual([frame]);
  });

  it('full recovery reseeds pair the reliable lane with one volatile copy', () => {
    const cm = new ConnectionManager();
    class VolatileWs extends FakeWs {
      volatile: Uint8Array[] = [];
      reliableBin: Uint8Array[] = [];
      sendVolatile(frame: Uint8Array): boolean { this.volatile.push(frame); return true; }
      sendReliableBinary(frame: Uint8Array): boolean { this.reliableBin.push(frame); return true; }
    }
    const ws = new VolatileWs('a');
    cm.register('a', asWs(ws));
    cm.beginCollect();
    const frame = new Uint8Array([0x54, 0x1B, 1, 2, 3]);
    expect(cm.sendBinaryToPlayer('a', frame, true, true, true)).toBe('sent');
    cm.flushOutboxes();
    expect(ws.volatile).toEqual([frame]);
    expect(ws.reliableBin).toEqual([frame]);
    expect(ws.sentRaw.length).toBe(0);
  });

  it('forced recovery frames prefer the HoL-isolated recovery lane when present', () => {
    const cm = new ConnectionManager();
    class RecoveryWs extends FakeWs {
      reliableBin: Uint8Array[] = [];
      recoveryBin: Uint8Array[] = [];
      sendReliableBinary(frame: Uint8Array): boolean { this.reliableBin.push(frame); return true; }
      sendRecoveryBinary(frame: Uint8Array): boolean { this.recoveryBin.push(frame); return true; }
    }
    const ws = new RecoveryWs('a');
    cm.register('a', asWs(ws));
    const frame = new Uint8Array([0x54, 0x1B, 1, 2, 3]);
    expect(cm.sendBinaryToPlayer('a', frame, true, true)).toBe('sent');
    expect(ws.recoveryBin).toEqual([frame]);
    expect(ws.reliableBin.length).toBe(0);
  });

  it('queued evScratch frames survive a ring wrap - bytes must not morph mid-window', () => {
    // The 128-slot evScratch ring recycles - a collect window queuing
    // >128 distinct event frames wraps and overwrites the queued views:
    // a queued playerHit would flush as whatever the 129th encode wrote
    // (the missing-damage class). push() must copy retained ring views.
    const cm = new ConnectionManager();
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    cm.beginCollect();
    // 200 distinct small frames through evScratch - wraps the ring.
    const originals: number[] = [];
    for (let i = 0; i < 200; i++) {
      const { u8 } = evScratch(8);
      u8[0] = i & 0xFF;
      cm.sendBinaryToPlayer('a', u8.subarray(0, 8));
      originals.push(i & 0xFF);
    }
    cm.flushOutboxes();
    // Every queued frame flushed in one batch - decode the subframes and
    // verify each still carries its OWN tag byte, not a wrapped sibling's.
    const sent = ws.sentRaw[0] as Uint8Array;
    const seen: number[] = [];
    for (const sub of iterBatch(sent)) {seen.push(sub[0] ?? -1);}
    expect(seen.length).toBe(200);
    expect(seen).toEqual(originals);
  });

  it('batch frame lengths encode little-endian above one byte', () => {
    const a = new Uint8Array(300).fill(7);
    const b = new Uint8Array([9, 8]);
    const batch = encodeBatch([a, b]);
    const parts = [...iterBatch(batch)];
    expect(parts.length).toBe(2);
    expect(parts[0]!.length).toBe(300);
    expect(parts[0]![0]).toBe(7);
    expect(Array.from(parts[1]!)).toEqual([9, 8]);
  });

  it('journaled binary events replay verbatim, interleaved in seq order with JSON', () => {
    // playerHit/playerKill ride broadcastBinaryReliable now - the damage
    // stream a reclaim must replay. If binary frames skipped the journal
    // or reordered against JSON, a reconnecting client silently loses
    // hits - the "missing damage" failure class.
    const cm = new ConnectionManager();
    const hit = new Uint8Array([0x13, 0xAA, 1, 2, 3]);      // WIRE_HIT kind byte
    const kill = new Uint8Array([0x19, 0xBB, 4, 5, 6]);
    for (let i = 0; i < 5; i++) {cm.broadcast({ type: 'chat', playerId: 'x', text: `j${i}` } as ServerMessage);}
    cm.broadcastBinaryReliable(hit, true);                  // journaled
    for (let i = 0; i < 5; i++) {cm.broadcast({ type: 'chat', playerId: 'x', text: `k${i}` } as ServerMessage);}
    cm.broadcastBinaryReliable(kill, 'volatile');
    cm.broadcastBinaryReliable(new Uint8Array([0x14, 0xCC])); // unjournaled - never replays

    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    // Replay from seq 5 - should see the hit (6), k0..k4 (7-11), kill (12).
    const n = cm.replayTo('a', asWs(ws), 5);
    expect(n).toBe(7);
    expect(ws.sentRaw[0]).toBeInstanceOf(Uint8Array);
    expect(Array.from(ws.sentRaw[0] as Uint8Array)).toEqual([0x13, 0xAA, 1, 2, 3]);
    expect(ws.sentRaw[6]).toBeInstanceOf(Uint8Array);
    expect(Array.from(ws.sentRaw[6] as Uint8Array)).toEqual([0x19, 0xBB, 4, 5, 6]);
    // The JSON middle is strings, order preserved around the binary frames.
    expect(JSON.parse(ws.sentRaw[1] as string).text).toBe('k0');
  });

  it('volatile binary honors only/exclude addressing on replay', () => {
    const cm = new ConnectionManager();
    const knock = new Uint8Array([0x18, 1, 2, 3]);
    cm.sendBinToPlayerReliable('a', knock, 'volatile');     // only=a
    cm.broadcastBinaryReliable(new Uint8Array([0x17, 9]), 'volatile', 'a'); // exclude=a
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    const n = cm.replayTo('a', asWs(ws), 0);
    expect(n).toBe(1);
    expect(Array.from(ws.sentRaw[0] as Uint8Array)).toEqual([0x18, 1, 2, 3]);
  });

  it('volatile cues replay while fresh - durable facts always replay', () => {
    const cm = new ConnectionManager();
    cm.broadcast({ type: 'playerShot', id: 'shot-1' } as ServerMessage); // volatile
    cm.broadcast({ type: 'chat', playerId: 'x', text: 'fact' } as ServerMessage); // durable
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    cm.replayTo('a', asWs(ws), 0);
    const types = ws.sentRaw.map(typeOf);
    expect(types).toContain('playerShot');
    expect(types).toContain('chat');
  });

  it('journal eviction is counted and reclaimed gaps are visible', () => {
    const cm = new ConnectionManager();
    let wrapped = 0;
    cm.onJournalWrap = (d) => { wrapped += d; };
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    // Eviction fires in JOURNAL_EVICT_CHUNK-sized drops once the journal
    // overshoots MAX+CHUNK - the first wrap sheds CHUNK+1, not a 1-by-1
    // drip. The counts below ride the constants so a re-tune re-derives
    // them instead of breaking.
    const MAX = ConnectionManager.JOURNAL_MAX, CHUNK = ConnectionManager.JOURNAL_EVICT_CHUNK;
    const dropped = CHUNK + 1;
    for (let i = 0; i < MAX + CHUNK + 1; i++) {cm.broadcast({ type: 'chat', playerId: 'x', text: `${i}` } as ServerMessage);}
    expect(wrapped).toBe(dropped);
    expect(cm.journalDropped).toBe(dropped);

    // A reclaim asking for seq 0 missed frames that no longer exist - 
    // the gap must be COUNTED, not silently skipped.
    let gap = -1;
    cm.onReclaimGap = (_pid, missed) => { gap = missed; };
    ws.sentRaw.length = 0;
    cm.replayTo('a', asWs(ws), 0);
    expect(gap).toBe(dropped);
    // ...but every surviving frame still replays.
    expect(ws.sentRaw.length).toBe(MAX);
  });

  it('unjournaled sequence holes do not inflate reclaimGap', () => {
    const cm = new ConnectionManager();
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    const MAX = ConnectionManager.JOURNAL_MAX, CHUNK = ConnectionManager.JOURNAL_EVICT_CHUNK;
    const dropped = CHUNK + 1;
    for (let i = 0; i < MAX + CHUNK + 1; i++) {
      cm.broadcast({ type: 'ping', timestamp: i } as ServerMessage); // consumes ev but never journals
      cm.broadcast({ type: 'chat', playerId: 'x', text: `${i}` } as ServerMessage);
    }
    let gap = -1;
    cm.onReclaimGap = (_pid, missed) => { gap = missed; };
    cm.replayTo('a', asWs(ws), 0);
    expect(gap).toBe(dropped);
  });

  it('tick frames shed at backlog while reliable lane still queues', () => {
    const cm = new ConnectionManager();
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    // Open the intro gate first - a fresh join holds ticks, not sheds.
    cm.sendBinaryToPlayer('a', new Uint8Array(8));
    ws.buffered = 300 * 1024; // past MAX_TICK_BACKLOG
    expect(cm.sendBinaryToPlayer('a', new Uint8Array(8))).toBe('backlogged');
    expect(ws.sentRaw.length).toBe(1); // the gate-open frame only
    // Reliable JSON still flows - it counts toward the drown drain.
    // (sentRaw=2: the gate-open tick frame + this chat frame.)
    cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: 'hi' } as ServerMessage);
    expect(ws.sentRaw.length).toBe(2);
  });

  it('backlogged socket degrades to sparse keepalive - every 4th tick still rides', () => {
    // Degrade-never-cull: a congested-but-draining link must keep SOME
    // world state flowing (~5Hz) or its remotes freeze solid for the
    // whole drown window - the bigSoak stall signature. The shed count
    // stays honest: 3 of 4 still return 'backlogged'.
    const cm = new ConnectionManager();
    const ws = new FakeWs('a');
    cm.register('a', asWs(ws));
    cm.sendBinaryToPlayer('a', new Uint8Array(8)); // gate-open
    ws.buffered = 300 * 1024;
    ws.sentRaw.length = 0;
    const verdicts: string[] = [];
    for (let i = 0; i < 24; i++) {verdicts.push(cm.sendBinaryToPlayer('a', new Uint8Array(8)));}
    expect(verdicts.filter((v) => v === 'backlogged').length).toBe(18);
    expect(verdicts.filter((v) => v === 'sparse').length).toBe(6);
    expect(ws.sentRaw.length).toBe(6);
  });

  it('drowned socket gets marked, skipped, then closed after the window', () => {
    const cm = new ConnectionManager();
    let drowned = '';
    cm.onDrowned = (pid) => { drowned = pid; };
    const ws = new FakeWs('a');
    ws.buffered = 5 * 1024 * 1024; // past DROWN_BYTES
    cm.register('a', asWs(ws));

    // First sighting just starts the clock - the send still goes.
    cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: '1' } as ServerMessage);
    expect(ws.sentRaw.length).toBe(1);
    expect(ws.data.slowSince).toBeTypeOf('number');

    // Still inside SLOW_FOR_MS - sends are skipped but no close yet.
    cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: '2' } as ServerMessage);
    expect(ws.sentRaw.length).toBe(1);

    // Age the mark past the window - next send closes it as drowned.
    ws.data.slowSince = Date.now() - 6000;
    cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: '3' } as ServerMessage);
    expect(drowned).toBe('a');
    expect(ws.closed?.code).toBe(1011);
  });

  it('drowned durable frames hold for drain while transient cues shed', () => {
    const cm = new ConnectionManager();
    const ws = new FakeWs('a');
    ws.buffered = 5 * 1024 * 1024;
    cm.register('a', asWs(ws));

    cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: 'first' } as ServerMessage);
    expect(ws.sentRaw.length).toBe(1); // first sighting still rides and arms the mark
    cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: 'durable' } as ServerMessage);
    cm.sendToPlayer('a', { type: 'playerHit', targetId: 'a', shooterId: 'x', damage: 1, health: 99 } as ServerMessage);
    expect(ws.sentRaw.length).toBe(1); // durable held server-side, transient cue intentionally dropped

    for (let i = 0; i < 3; i += 1) {cm.flushOutboxes();}
    expect(ws.sentRaw.length).toBe(1); // still drowned: no silent clear
    ws.buffered = 1024;
    cm.flushOutboxes(); // fourth flush samples the drain and releases the ordered batch
    expect(ws.sentRaw.length).toBe(2);
    const held = ws.sentRaw[1]!;
    const text = held instanceof Uint8Array ? decodeWireJson(held) : held;
    expect(text).toContain('"text":"durable"');
    expect(text).not.toContain('playerHit');
  });

  it('critical binary edges hold through the drown window instead of vanishing', () => {
    const cm = new ConnectionManager();
    const ws = new FakeWs('a');
    ws.buffered = 5 * 1024 * 1024;
    cm.register('a', asWs(ws));
    const spawn = new Uint8Array([MAGIC, WIRE_PROJSPAWN, 1, 2, 3]);
    const superseding = new Uint8Array([MAGIC, 99, 1]);

    cm.broadcastBinaryReliable(spawn);
    expect(ws.sentRaw.length).toBe(1); // first sighting rides and arms the mark
    cm.broadcastBinaryReliable(spawn);
    cm.broadcastBinaryReliable(superseding);
    const tick = new Uint8Array([MAGIC, WIRE_TICK, 0]);
    const bounce = new Uint8Array([MAGIC, WIRE_PROJBOUNCE, 1]);
    (cm as unknown as { push(pid: string, frame: Uint8Array): void }).push('a', tick);
    (cm as unknown as { push(pid: string, frame: Uint8Array): void }).push('a', bounce);
    expect(ws.sentRaw.length).toBe(1);

    ws.buffered = 1024;
    for (let i = 0; i < 4; i += 1) {cm.flushOutboxes();}
    expect(ws.sentRaw.length).toBe(2);
    expect(ws.sentRaw[1]).toBe(spawn);
    expect(ws.sentRaw.some((f) => f === superseding)).toBe(false);
  });

  it('critical broadcast JSON holds through the drown window instead of vanishing', () => {
    const cm = new ConnectionManager();
    const ws = new FakeWs('a');
    ws.buffered = 5 * 1024 * 1024;
    cm.register('a', asWs(ws));
    const left = { type: 'playerLeft', playerId: 'x' } as unknown as ServerMessage;

    cm.broadcast(left);
    expect(ws.sentRaw.length).toBe(1);
    cm.broadcast(left);
    expect(ws.sentRaw.length).toBe(1);
    cm.beginCollect();
    cm.broadcast({ type: 'playerHit', targetId: 'a', shooterId: 'x', damage: 1, health: 99 } as ServerMessage);

    ws.buffered = 1024;
    for (let i = 0; i < 4; i += 1) {cm.flushOutboxes();}
    expect(ws.sentRaw.length).toBe(2);
    const held = ws.sentRaw[1]!;
    const text = held instanceof Uint8Array ? decodeWireJson(held) : held;
    expect(text).toContain('playerLeft');
    expect(text).not.toContain('playerHit');
  });

  it('critical broadcast JSON bypasses unattributable topic fanout', () => {
    const cm = new ConnectionManager();
    cm.setTopic('room');
    const topics: string[] = [];
    const pub = (topic: string): number => { topics.push(topic); return 1; };
    ConnectionManager.publishFns.add(pub);
    try {
      const ws = new SubscribingFakeWs('a');
      cm.register('a', asWs(ws));
      cm.broadcast({ type: 'playerLeft', playerId: 'x' } as unknown as ServerMessage);
      expect(topics.includes('room')).toBe(false);
      expect(topics.some((t) => t.startsWith('u'))).toBe(true);
      expect(ws.sentRaw.length).toBe(0); // publish transport, not ws.send
    } finally {
      ConnectionManager.publishFns.delete(pub);
    }
  });

  it('binary lanes feed the drown clock - a stalled binary-only reader closes', () => {
    const cm = new ConnectionManager();
    let drowned = '';
    cm.onDrowned = (pid) => { drowned = pid; };
    const ws = new FakeWs('a');
    ws.buffered = 5 * 1024 * 1024; // past DROWN_BYTES
    cm.register('a', asWs(ws));

    // Reliable binary (ball segments) previously sent blind - no clock, no
    // skip. First sighting starts the clock and lets the frame through.
    cm.broadcastBinaryReliable(new Uint8Array(8));
    expect(ws.sentRaw.length).toBe(1);
    expect(ws.data.slowSince).toBeTypeOf('number');

    // Tick frames shed above the cap AND feed the same clock. The gate
    // is still armed (outbox never drained) - held is honest too, so
    // accept either non-sent verdict as "shed at backlog".
    expect(cm.sendBinaryToPlayer('a', new Uint8Array(8))).not.toBe('sent');
    expect(ws.sentRaw.length).toBe(1);

    // Aged mark - the next binary send closes the socket as drowned.
    ws.data.slowSince = Date.now() - 6000;
    cm.broadcastBinaryReliable(new Uint8Array(8));
    expect(drowned).toBe('a');
    expect(ws.closed?.code).toBe(1011);
    expect(ws.sentRaw.length).toBe(1);
  });

  it('a draining socket clears its mark - transient spike is not a drown', () => {
    const cm = new ConnectionManager();
    let drowned = '';
    cm.onDrowned = (pid) => { drowned = pid; };
    const ws = new FakeWs('a');
    ws.buffered = 5 * 1024 * 1024;
    cm.register('a', asWs(ws));
    cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: '1' } as ServerMessage);
    expect(ws.data.slowSince).toBeTypeOf('number');
    // Socket drains before the window closes - mark clears, no drown.
    ws.buffered = 1024;
    ws.data.slowSince = Date.now() - 6000; // even an aged mark clears on drain
    cm.sendToPlayer('a', { type: 'chat', playerId: 'x', text: '2' } as ServerMessage);
    expect(ws.data.slowSince).toBeUndefined();
    expect(drowned).toBe('');
    expect(ws.closed).toBeNull();
  });
});

describe('redundant projectile lifecycle relays', () => {
  class VolatileWs extends FakeWs {
    volatile: Uint8Array[] = [];
    sendVolatile(frame: Uint8Array): boolean { this.volatile.push(frame); return true; }
  }
  const spawnRelay = (capable: boolean): { ws: VolatileWs; flush(): void } => {
    const cm = new ConnectionManager();
    const ws = new VolatileWs('a');
    if (capable) {ws.data.clientCaps = { projspawnDup: 1 };}
    cm.register('a', asWs(ws));
    cm.beginCollect();
    cm.broadcastBinaryReliable(new Uint8Array([MAGIC, WIRE_PROJSPAWN, 1, 2, 3]));
    return { ws, flush: (): void => cm.flushOutboxes() };
  };

  it('legacy clients stay reliable-only', () => {
    const { ws, flush } = spawnRelay(false);
    expect(ws.volatile).toEqual([]);
    flush();
    expect(ws.sentRaw.length).toBe(1);
  });

  it('capable clients get spaced volatile copies without replacing the reliable one', () => {
    const { ws, flush } = spawnRelay(true);
    expect(ws.volatile.length).toBe(1);
    expect(ws.sentRaw.length).toBe(0);
    flush();
    expect(ws.sentRaw.length).toBe(1);
    expect(ws.volatile.length).toBe(1);
    flush();
    expect(ws.volatile.length).toBe(2);
    flush();
    expect(ws.volatile.length).toBe(2);
    flush();
    expect(ws.volatile.length).toBe(3);
  });

  const goneRelay = (capable: boolean): { ws: VolatileWs; flush(): void } => {
    const cm = new ConnectionManager();
    const ws = new VolatileWs('a');
    if (capable) {ws.data.clientCaps = { projgoneDup: 1 };}
    cm.register('a', asWs(ws));
    cm.beginCollect();
    cm.broadcastBinaryReliable(new Uint8Array([MAGIC, WIRE_PROJGONE, 1, 2, 3]));
    return { ws, flush: (): void => cm.flushOutboxes() };
  };

  it('gone edges follow their own capability bit', () => {
    const legacy = goneRelay(false);
    expect(legacy.ws.volatile).toEqual([]);
    const capable = goneRelay(true);
    expect(capable.ws.volatile.length).toBe(1);
    capable.flush();
    expect(capable.ws.sentRaw.length).toBe(1);
  });

  it('bounce keyframes follow their own capability bit', () => {
    const cm = new ConnectionManager();
    const ws = new VolatileWs('a');
    ws.data.clientCaps = { projbounceDup: 1 };
    cm.register('a', asWs(ws));
    cm.beginCollect();
    cm.broadcastBinaryReliable(new Uint8Array([MAGIC, WIRE_PROJBOUNCE, 1, 2, 3]));
    expect(ws.volatile.length).toBe(1);
    cm.flushOutboxes();
    expect(ws.sentRaw.length).toBe(1);
  });

  it('teleport edges get capability-gated spaced volatile copies without replacing the reliable one', () => {
    const cm = new ConnectionManager();
    cm.serverMsOf = () => 1000;
    const ws = new VolatileWs('a');
    ws.data.clientCaps = { teleportDup: 1 };
    cm.register('a', asWs(ws));
    cm.beginCollect();
    cm.broadcast({ type: 'teleport', playerId: 'bot', position: { x: 1, y: 2, z: 3 }, velocity: { x: 0, y: 0, z: 0 } } as ServerMessage);
    expect(ws.volatile.length).toBe(1);
    const edge = JSON.parse(decodeWireJson(ws.volatile[0]!) ?? '{}') as { type?: string; reseatMs?: number };
    expect(edge.type).toBe('teleport');
    expect(edge.reseatMs).toBe(1050);
    expect(cm.reseatFloorOf('bot', 21)).toBe(21);
    expect(cm.reseatFloorOf('bot', 142)).toBeUndefined();
    cm.flushOutboxes();
    expect(ws.sentRaw.length).toBe(1);
    cm.flushOutboxes();
    expect(ws.volatile.length).toBe(2);
    cm.flushOutboxes();
    cm.flushOutboxes();
    expect(ws.volatile.length).toBe(3);

    const legacyCm = new ConnectionManager();
    const legacy = new VolatileWs('b');
    legacyCm.register('b', asWs(legacy));
    legacyCm.beginCollect();
    legacyCm.broadcast({ type: 'teleport', playerId: 'bot', position: { x: 1, y: 2, z: 3 }, velocity: { x: 0, y: 0, z: 0 } } as ServerMessage);
    expect(legacy.volatile).toEqual([]);
  });

  it('respawn edges follow their own reseat capability bit', () => {
    const cm = new ConnectionManager();
    const ws = new VolatileWs('a');
    ws.data.clientCaps = { respawnDup: 1 };
    cm.register('a', asWs(ws));
    cm.beginCollect();
    cm.broadcast({ type: 'playerRespawn', playerId: 'bot', internalId: 'bot', position: { x: 1, y: 2, z: 3 }, rotation: { yaw: 0, pitch: 0 } } as ServerMessage);
    expect(ws.volatile.length).toBe(1);
    expect(decodeWireJson(ws.volatile[0]!)).toContain('playerRespawn');
    cm.flushOutboxes();
    expect(ws.sentRaw.length).toBe(1);

    const legacyCm = new ConnectionManager();
    const legacy = new VolatileWs('b');
    legacyCm.register('b', asWs(legacy));
    legacyCm.beginCollect();
    legacyCm.broadcast({ type: 'playerRespawn', playerId: 'bot', internalId: 'bot', position: { x: 1, y: 2, z: 3 }, rotation: { yaw: 0, pitch: 0 } } as ServerMessage);
    expect(legacy.volatile).toEqual([]);
  });

  it('seq-carrying hit edges get spaced volatile copies without a lifecycle capability bit', () => {
    const cm = new ConnectionManager();
    const ws = new VolatileWs('a');
    cm.register('a', asWs(ws));
    const hit = new Uint8Array(19);
    hit[0] = MAGIC; hit[1] = WIRE_HIT; hit[14] = 2;
    cm.beginCollect();
    cm.broadcastBinaryReliable(hit);
    expect(ws.volatile.length).toBe(1);
    cm.flushOutboxes();
    expect(ws.sentRaw.length).toBe(1);
    cm.flushOutboxes();
    expect(ws.volatile.length).toBe(2);
    cm.flushOutboxes();
    cm.flushOutboxes();
    expect(ws.volatile.length).toBe(3);

    const noSeq = new Uint8Array(19);
    noSeq[0] = MAGIC; noSeq[1] = WIRE_HIT;
    const before = ws.volatile.length;
    cm.broadcastBinaryReliable(noSeq);
    expect(ws.volatile.length).toBe(before);
  });
});
