import { describe, expect, it } from 'bun:test';
import { SessionManager } from '../../src/SessionManager.ts';
import { SessionRegistry } from '../../src/sessionRegistry.ts';
import { mkRoom } from './harness.ts';
import type { WebSocketData } from '../../src/types.ts';

// Reconnect (F5) flow: a dropped socket starts a grace period instead of
// killing the session; a rejoin with the right token reclaims the slot -
// same health, same position, respawn re-armed. Wrong token or a claimed
// id is rejected. Covers the gap the soak notes flagged.

function fakeWs() {
  return {
    remoteAddress: '10.0.0.1',
    readyState: 1, // OPEN - ConnectionManager's send guard requires it
    data: {} as WebSocketData,
    closed: [] as { code: number; reason: string }[],
    sent: [] as unknown[],
    send(d: string | ArrayBuffer) { this.sent.push(JSON.parse(typeof d === 'string' ? d : new TextDecoder().decode(d))); },
    close(code: number, reason: string) { this.closed.push({ code, reason }); },
  };
}
type FakeWs = ReturnType<typeof fakeWs>;

function mkSessions(room: ReturnType<typeof mkRoom>, deps: Record<string, unknown> = {}) {
  const rooms = new Map([[room.name, room]]);
  const playerRoom = new Map<string, typeof room>();
  const specRooms = new Map<string, typeof room>();
  const ops = { joins: 0, tierWs: 0, tierWt: 0, tierRtc: 0, tierOther: 0, joinWaitMsSum: 0, joinWaitMsMax: 0, joinWorkMsSum: 0, joinWorkMsMax: 0, joinN: 0 };
  const registry = new SessionRegistry();
  room.sessions = registry; // grace reads (empty check, tick skip) resolve here
  return {
    mgr: new SessionManager({
      rooms, playerRoom, specRooms,
      roomFor: () => room,
      quickRoom: () => room,
      roomOfPlayer: (id) => rooms.has(room.name) && room.players.getPlayer(id) ? room : undefined,
      totalPlayers: () => playerRoom.size,
      ops,
      registry,
      departSpectator: () => false,
      removePlayerCompletely: () => undefined,
      ...deps,
    }),
    playerRoom, ops, registry,
  };
}

// A dropped socket in registry terms: seat already exists from the
// real join; disconnect moves it to grace with a parked countdown.
const dropToGrace = (reg: SessionRegistry, id: string, ms = 60_000) => reg.disconnect(id, 'socket closed', ms, () => {});

const join = (mgr: SessionManager, ws: FakeWs, playerId: string, token?: string, resumeSeq?: number) =>
  mgr.handle(ws as never, { type: 'join', playerId, room: 't', token, resumeSeq });

// Identity rejects send sessionRejected THEN close on a flush delay -
// asserting closed[] must wait out that deferral.
const flush = () => new Promise((r) => setTimeout(r, 40));

describe('grace reconnect', () => {
  it('reclaims the slot with the session token - state preserved', () => {
    const room = mkRoom({}, 'tdm');
    const { mgr, playerRoom, registry } = mkSessions(room);
    const ws1 = fakeWs();
    join(mgr, ws1, 'p1');
    const p = room.players.getPlayer('p1')!;
    p.health = 42;
    p.position.x = 7;
    // Socket drops → grace bookkeeping (mirrors GameServer.onClose).
    dropToGrace(registry, 'p1');

    const ws2 = fakeWs();
    join(mgr, ws2, 'p1', room.sessionTokens.get('p1'));
    expect(ws2.closed.length).toBe(0);
    expect(registry.state('p1')).toBe('active'); // grace cancelled, re-seated
    expect(room.players.getPlayer('p1')!.health).toBe(42); // state kept
    expect(room.players.getPlayer('p1')!.position.x).toBe(7);
    // Reclaim re-seats the existing playerRoom mapping rather than
    // re-registering - the entry stays, the room is unchanged.
    expect(playerRoom.get('p1')).toBe(room);
  });

  it('rejects a reclaim with a wrong token', async () => {
    const room = mkRoom({}, 'tdm');
    const { mgr, registry } = mkSessions(room);
    join(mgr, fakeWs(), 'p1');
    dropToGrace(registry, 'p1');
    const ws2 = fakeWs();
    join(mgr, ws2, 'p1', 'forged');
    await flush();
    expect(ws2.closed[0]?.reason).toBe('Invalid session token');
    expect(registry.state('p1')).toBe('grace'); // slot still held for owner
  });

  it('rejects a duplicate id while the original is connected', async () => {
    const room = mkRoom({}, 'tdm');
    const { mgr } = mkSessions(room);
    join(mgr, fakeWs(), 'p1');
    const ws2 = fakeWs();
    join(mgr, ws2, 'p1'); // no token → fails auth, can't even probe the slot
    await flush();
    expect(ws2.closed[0]?.reason).toBe('Invalid session token');
  });

  it('a valid token evicts a zombie socket still holding the seat', () => {
    // RTC flap path: the old datachannel's close can lag or be lost while
    // the client has already reconnected - rejecting that join as
    // 'already connected' loops the client forever. The session token
    // proves ownership, so the stale socket is closed and re-seated.
    const room = mkRoom({}, 'tdm');
    const { mgr, registry } = mkSessions(room);
    const ws1 = fakeWs();
    join(mgr, ws1, 'p1');
    const ws2 = fakeWs();
    join(mgr, ws2, 'p1', room.sessionTokens.get('p1'));
    expect(ws2.closed.length).toBe(0); // reclaimed, not rejected
    expect(ws1.closed[0]?.reason).toBe('replaced by reconnect'); // zombie evicted
    expect(room.connections.getConnection('p1') as unknown).toBe(ws2); // live seat is the new socket
    expect(registry.state('p1')).toBe('active'); // no phantom grace entry
  });

  it('reclaim replays only the reliable frames missed since resumeSeq', () => {
    // Offset-cursor recovery: the client presents the last `ev` it
    // processed, the journal replays the gap, and gameState stays the
    // final word. Broadcasts qualify; frames aimed at others don't.
    const room = mkRoom({}, 'tdm');
    const { mgr, registry } = mkSessions(room);
    const ws1 = fakeWs();
    join(mgr, ws1, 'p1');
    join(mgr, fakeWs(), 'p2');
    dropToGrace(registry, 'p1');
    // p1's watermark: the last frame it processed before dying (gameState).
    const ev = (ws1.sent[ws1.sent.length - 1] as { ev?: number }).ev ?? 0;
    // Events that land while p1's socket is dead.
    room.connections.broadcast({ type: 'chat', playerId: 'p2', message: 'missed me?' } as never);
    room.connections.sendToPlayer('p2', { type: 'chat', playerId: 'srv', message: 'not for p1' } as never);
    const ws2 = fakeWs();
    join(mgr, ws2, 'p1', room.sessionTokens.get('p1'), ev);
    const replayed = ws2.sent.filter((m) => (m as { type?: string }).type === 'chat');
    expect(replayed.length).toBe(1);
    expect((replayed[0] as { message?: string }).message).toBe('missed me?');
  });

  it('stateHash never replays - a stale hash reads as phantom desync', () => {
    // The probe self-repeats every 2s, so a journaled copy only ever
    // delivers a seconds-old hash against a replica that kept moving.
    const room = mkRoom({}, 'tdm');
    const { mgr, registry } = mkSessions(room);
    const ws1 = fakeWs();
    join(mgr, ws1, 'p1');
    dropToGrace(registry, 'p1');
    const ev = (ws1.sent[ws1.sent.length - 1] as { ev?: number }).ev ?? 0;
    room.connections.broadcast({ type: 'stateHash', hash: 'dead', tick: 1, playerCount: 1, timestamp: 0, replica: {} } as never);
    room.connections.broadcast({ type: 'chat', playerId: 'p2', message: 'real' } as never);
    const ws2 = fakeWs();
    join(mgr, ws2, 'p1', room.sessionTokens.get('p1'), ev);
    expect(ws2.sent.some((m) => (m as { type?: string }).type === 'stateHash')).toBe(false);
    expect(ws2.sent.some((m) => (m as { type?: string }).type === 'chat')).toBe(true);
  });

  it('a stale socket close is a no-op after reclaim (seat generation)', () => {
    const room = mkRoom({}, 'tdm');
    const { mgr } = mkSessions(room);
    const ws1 = fakeWs();
    join(mgr, ws1, 'p1');
    const ws2 = fakeWs();
    join(mgr, ws2, 'p1', room.sessionTokens.get('p1')); // re-seat bumps gen
    // The reclaim itself is what closed ws1 - its gen no longer matches.
    expect(ws1.closed[0]?.reason).toBe('replaced by reconnect');
    expect(room.connections.getConnection('p1') as unknown).toBe(ws2);
  });

  it('a different-room join needs the seat token - bare id cannot grief-kick', async () => {
    // The different-room early-out used to removePlayerCompletely BEFORE
    // any auth ran - one crafted join retired any live/grace seat on any
    // room. The seat token is the same id-keyed HMAC the client stores.
    const room = mkRoom({}, 'tdm');
    const removed: string[] = [];
    const { mgr } = mkSessions(room, {
      removePlayerCompletely: (_r: unknown, id: string): void => { removed.push(id); },
    });
    join(mgr, fakeWs(), 'p1'); // live seat in room 't'

    // Grief attempt: no token, different room → reject, seat untouched.
    const attacker = fakeWs();
    mgr.handle(attacker as never, { type: 'join', playerId: 'p1', room: 'other' });
    await flush();
    expect(attacker.closed[0]?.reason).toBe('Invalid session token');
    expect(removed).toEqual([]);
    expect(room.players.getPlayer('p1')).not.toBeUndefined();

    // The real owner CAN move rooms - the seat retires legitimately.
    const owner = fakeWs();
    mgr.handle(owner as never, { type: 'join', playerId: 'p1', room: 'other', token: room.sessionTokens.get('p1') });
    expect(removed).toEqual(['p1']);
  });
});

describe('socket-owned transport truth', () => {
  it('a wt socket owns binLane caps even when the join omits transport', () => {
    const room = mkRoom({}, 'tdm');
    const { mgr } = mkSessions(room);
    const ws = fakeWs();
    ws.data.socketTransport = 'wt';
    join(mgr, ws, 'p1'); // the production bug shape: no reliable client stamp
    expect(room.players.getPlayer('p1')!.transport).toBe('wt');
    const gs = ws.sent.find((m) => (m as { type?: string }).type === 'gameState') as { caps?: { binLane?: number } };
    expect(gs.caps?.binLane).toBe(1);
  });

  it('reclaim restamps transport from the live socket, not the old seat', () => {
    const room = mkRoom({}, 'tdm');
    const { mgr, registry } = mkSessions(room);
    const ws1 = fakeWs();
    ws1.data.socketTransport = 'ws';
    join(mgr, ws1, 'p1');
    expect(room.players.getPlayer('p1')!.transport).toBe('ws');
    dropToGrace(registry, 'p1');

    const ws2 = fakeWs();
    ws2.data.socketTransport = 'wt';
    join(mgr, ws2, 'p1', room.sessionTokens.get('p1'));
    expect(room.players.getPlayer('p1')!.transport).toBe('wt');
    const gs = ws2.sent.find((m) => (m as { type?: string }).type === 'gameState') as { caps?: { binLane?: number } };
    expect(gs.caps?.binLane).toBe(1);
  });
});
