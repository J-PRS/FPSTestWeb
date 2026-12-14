import { test, expect, describe, afterEach } from 'bun:test';
import { GameServer } from '../src/GameServer.ts';

function fakeWs() {
  return {
    data: {} as { playerId?: string },
    sent: [] as string[],
    send(d: string | ArrayBuffer) { this.sent.push(typeof d === 'string' ? d : new TextDecoder().decode(d)); },
    close() { /* no-op */ },
    readyState: 1,
  };
}

type Ws = ReturnType<typeof fakeWs>;

/** Room-instance identity spine: one number per construction, restart
 *  handoff carries it, gameState stamps it - the client's continuation/
 *  transition classification is only as honest as this roundtrip. */
describe('roomEpoch identity spine', () => {
  const servers: GameServer[] = [];
  afterEach((): void => { while (servers.length > 0) {servers.pop()!.stop();} });

  async function seatPlayer(gs: GameServer, ws: Ws, pid: string): Promise<void> {
    gs.onOpen(ws as never);
    gs.onMessage(ws as never, JSON.stringify({ type: 'join', playerId: pid, room: 'default', mode: 'dm' }));
    const {rooms} = (gs as unknown as { rooms: Map<string, { terrainReady?: Promise<unknown> }> });
    await rooms.get('default')?.terrainReady;
  }

  function epochOf(gs: GameServer): number {
    const {rooms} = (gs as unknown as { rooms: Map<string, { epoch: number }> });
    return rooms.get('default')!.epoch;
  }

  test('gameState stamps the room epoch', async () => {
    const gs = new GameServer();
    servers.push(gs);
    (gs as unknown as { tickLoop: { stop(): void } }).tickLoop.stop();
    const ws = fakeWs();
    await seatPlayer(gs, ws, 'p1');
    const gsFrame = ws.sent.map((m): unknown => { try { return JSON.parse(m); } catch { return null; } })
      .find((m): m is { type: string } => (m as { type?: string } | null)?.type === 'gameState') as { roomEpoch?: number } | undefined;
    expect(gsFrame).toBeDefined();
    expect(gsFrame!.roomEpoch).toBe(epochOf(gs));
    expect(gsFrame!.roomEpoch).toBeGreaterThan(0);
  });

  test('epochs mint monotonically; the handoff carries identity across a restart', async () => {
    const gs1 = new GameServer();
    servers.push(gs1);
    (gs1 as unknown as { tickLoop: { stop(): void } }).tickLoop.stop();
    const ws = fakeWs();
    await seatPlayer(gs1, ws, 'p1');
    const epoch1 = epochOf(gs1);
    expect(epoch1).toBeGreaterThan(0);

    const blob = gs1.exportRestore();
    const exported = (blob.rooms as { epoch?: number }[]).find((r): boolean => r.epoch !== undefined);
    expect(exported?.epoch).toBe(epoch1);

    // The "restart": a fresh process image ingests the handoff blob.
    const gs2 = new GameServer();
    servers.push(gs2);
    (gs2 as unknown as { tickLoop: { stop(): void } }).tickLoop.stop();
    gs2.restoreFrom(JSON.parse(JSON.stringify(blob)));
    expect(epochOf(gs2)).toBe(epoch1);

    // A room minted AFTER the restore must never collide with the
    // restored identity - the counter reseeds past the handoff.
    const rooms2 = (gs2 as unknown as { rooms: Map<string, { epoch: number; terrainReady?: Promise<unknown> }> }).rooms;
    gs2.onOpen(fakeWs() as never);
    const ws2 = fakeWs();
    gs2.onOpen(ws2 as never);
    gs2.onMessage(ws2 as never, JSON.stringify({ type: 'join', playerId: 'p2', room: 'fresh', mode: 'dm' }));
    await rooms2.get('fresh')?.terrainReady;
    expect(rooms2.get('fresh')!.epoch).toBeGreaterThan(epoch1);
  });
});
