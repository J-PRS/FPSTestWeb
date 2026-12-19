import { describe, it, expect } from 'bun:test';
import { mkRoom, pin } from './harness.ts';
import { WIRE } from '../../src/wire.ts';
import { buildRoomInfo } from '../../src/roomInfo.ts';
import { STATUS } from '../../../shared/status.ts';

// The flag is not the player: a carrier's cloak claim is masked at the
// ingest point, so no downstream reader (wire suppression, bots, sensors)
// ever has to know. The honest client force-drops the toggle at pickup;
// this is the untrusted-client backstop.
describe('scenario: flag carriers cannot cloak', () => {
  const grab = (): { room: ReturnType<typeof mkRoom>; carrierId: string; otherId: string } => {
    const room = mkRoom({
      mode: 'ctf', bots: 2,
      bases: { alpha: { x: -70, y: 60, z: 0 }, bravo: { x: 70, y: 60, z: 0 } },
    }, 'ctf');
    const players = [...room.players.getAllPlayers().values()];
    const carrier = players.find((p) => p.team === 'alpha')!;
    const other = players.find((p) => p.team === 'bravo')!;
    const bravoFlag = room.flags!.flags.get('bravo')!;
    carrier.position = { ...bravoFlag.pos };
    room.tickFlags(0.05);
    expect(room.flags!.flags.get('bravo')!.carrier).toBe(carrier.id);
    return { room, carrierId: carrier.id, otherId: other.id };
  };

  const sendCloakInput = (room: ReturnType<typeof mkRoom>, pid: string): void => {
    const info = buildRoomInfo(room, room.name);
    const h = { playerManager: room.players, roomInfo: info } as never;
    const entry = WIRE.inputMove;
    if (!entry?.handle) {throw new Error('inputMove wire handler missing');}
    entry.handle(h, pid, {
      type: 'inputMove',
      input: { forward: 0, right: 0, jump: 0, ski: 0, status: STATUS.CLOAK },
    } as never);
  };

  it("a carrier's cloak bit is masked off at ingest", () => {
    const { room, carrierId } = grab();
    const carrier = room.players.getPlayer(carrierId)!;
    pin(room, carrierId, { x: 0, y: 31, z: 0 });
    sendCloakInput(room, carrierId);
    expect(carrier.status & STATUS.CLOAK).toBe(0);
  });

  it('a non-carrier keeps the bit - the mask is carry-specific', () => {
    const { room, otherId } = grab();
    const other = room.players.getPlayer(otherId)!;
    pin(room, otherId, { x: 0, y: 31, z: 0 });
    sendCloakInput(room, otherId);
    expect(other.status & STATUS.CLOAK).toBe(STATUS.CLOAK);
  });

  it('dropping the flag restores cloak eligibility', () => {
    const { room, carrierId } = grab();
    const carrier = room.players.getPlayer(carrierId)!;
    pin(room, carrierId, { x: 0, y: 31, z: 0 });
    // Kill the carrier - the flag drops loose.
    carrier.isDead = true;
    room.tickFlags(0.05);
    expect(room.flags!.flags.get('bravo')!.state).toBe('dropped');
    carrier.isDead = false;
    sendCloakInput(room, carrierId);
    expect(carrier.status & STATUS.CLOAK).toBe(STATUS.CLOAK);
  });
});
