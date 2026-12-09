import { describe, it, expect } from 'bun:test';
import { mkRoom, watch, twoPlayers, step, freeze } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import type { ServerMessage } from '../../../shared/protocol.ts';

// The parity ledger keys the server shell's fate on the intent nonce - 
// if projectileDestroyed ever ships without shotId, every damage echo
// reads srvAt:"none" and the intent-loss/trajectory split goes dark.
describe('scenario: shotId echoes', () => {
  it('gone edge carries the intent nonce end to end', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const w = watch(room);
    const [a, b] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 62, z: 0 });
    freeze(room, b.id, { x: 40, y: 62, z: 0 }); // unfrozen bots fire - their shells race the scripted one into gones[0]

    room.messages.handleMessage(a.id, {
      type: 'shotFired', dir: { x: 1, y: -0.5, z: 0 }, pos: { x: 0, y: 62, z: 0 },
      weaponType: WeaponType.Disc, shotId: 's42',
    } as never);
    step(room, 60); // disc arcs down and dies - the gone edge must fire
    const gones = w.msgs.filter((m): m is Extract<ServerMessage, { type: 'projectileDestroyed' }> => m.type === 'projectileDestroyed');
    expect(gones.length).toBeGreaterThanOrEqual(1);
    const gone = gones.find((g) => g.shotId === 's42');
    expect(gone, `no gone for s42 in ${gones.map((g) => g.shotId).join(',')}`).toBeTruthy();
    expect(gone!.position).toBeTruthy();
  });
});
