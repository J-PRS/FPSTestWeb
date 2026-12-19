import { describe, it, expect } from 'bun:test';
import { GameServer } from '../src/GameServer.ts';

function fakeWs() {
  const sent: string[] = [];
  return {
    sent,
    data: {} as { playerId?: string },
    remoteAddress: '127.0.0.1',
    readyState: 1,
    send(m: string) { sent.push(m); return m.length; },
    close() {},
  } as any;
}

describe('deploy eid through the live wire path', () => {
  it('the accept ack carries the minted entity id end-to-end', async () => {
    const gs = new GameServer();
    const ws = fakeWs();
    gs.onMessage(ws, JSON.stringify({ type: 'join', playerId: 'p1', room: 'eid-room', mode: 'headhunt', bots: 0 }));
    const { rooms } = (gs as unknown as { rooms: Map<string, { terrainReady?: Promise<unknown>; players: { getPlayer(id: string): { position: { x: number; y: number; z: number }; beltCharges: number } | undefined }; drainCommands(): void }> });
    const room = rooms.get('eid-room')!;
    await room.terrainReady;
    const me = room.players.getPlayer('p1')!;
    me!.beltCharges = 10;

    gs.onMessage(ws, JSON.stringify({ type: 'deploy', kind: 'invstation', position: { x: me!.position.x + 2, y: me!.position.y, z: me!.position.z }, claimSeq: 5 }));
    room.drainCommands();

    const msgs: ({ type?: string; ok?: boolean; eid?: number; id?: number } | null)[] = ws.sent.map((s: string) => { try { return JSON.parse(s) as { type?: string; ok?: boolean; eid?: number; id?: number } | null; } catch { return null; } });
    const ack = msgs.find((m) => m?.type === 'claimAck');
    const spawn = msgs.find((m) => m?.type === 'deploySpawn');
    gs.stop();
    expect(ack?.ok).toBe(true);
    expect(typeof ack?.eid).toBe('number');
    expect(ack?.eid).toBe(spawn?.id); // verdict id IS the broadcast entity id
  });
});
