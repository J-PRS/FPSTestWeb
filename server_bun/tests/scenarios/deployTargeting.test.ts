import { describe, it, expect } from 'bun:test';
import { mkRoom, step, freeze, watch } from './harness.ts';
import type { ServerMessage } from '../../../shared/protocol.ts';
import type { PlayerState } from '../../src/types.ts';
import { STATUS } from '../../../shared/status.ts';
import { simNow, simNowAdvance, simMs } from '../../src/simClock.ts';

describe('scenario: deployable team targeting', () => {
  it('a turret shoots hostiles only - a teammate standing in range is ignored', () => {
    const room = mkRoom({ bots: 3 }, 'tdm');
    const w = watch(room);
    const [owner, mate, enemy] = [...room.players.getAllPlayers().values()].slice(0, 3) as [PlayerState, PlayerState, PlayerState];
    room.players.getPlayer(owner.id)!.team = 'alpha';
    room.players.getPlayer(mate.id)!.team = 'alpha';
    room.players.getPlayer(enemy.id)!.team = 'bravo';
    freeze(room, owner.id, { x: 0, y: 31, z: 0 });
    freeze(room, mate.id, { x: 14, y: 31, z: 0 });
    freeze(room, enemy.id, { x: 20, y: 31, z: 0 });
    room.deployables.handleDeploy(owner.id, 'turret', { x: 10, y: 31, z: 0 });
    w.msgs.length = 0;
    step(room, 80); // 4s - several fire intervals
    const shots = w.msgs.filter((m: ServerMessage) => m.type === 'turretShot');
    expect(shots.length).toBeGreaterThan(0);
    for (const s of shots) {
      expect((s as { targetId: string }).targetId).toBe(enemy.id);
    }
  });

  it('sensor-guided guns ignore cloak - reveal on fire reopens, expiry rehides', () => {
    const room = mkRoom({ bots: 2 }, 'tdm');
    const w = watch(room);
    const [owner, enemy] = [...room.players.getAllPlayers().values()].slice(0, 2) as [PlayerState, PlayerState];
    room.players.getPlayer(owner.id)!.team = 'alpha';
    room.players.getPlayer(enemy.id)!.team = 'bravo';
    freeze(room, owner.id, { x: 0, y: 31, z: 0 });
    freeze(room, enemy.id, { x: 20, y: 31, z: 0 });
    room.deployables.handleDeploy(owner.id, 'turret', { x: 10, y: 31, z: 0 });
    enemy.status = STATUS.CLOAK;
    enemy.lastFireSim = simMs(-Infinity); // patient, not shooting - invisible to the gun
    w.msgs.length = 0;
    step(room, 80);
    expect(w.msgs.filter((m: ServerMessage) => m.type === 'turretShot').length).toBe(0);
    // His own trigger pull re-opens him for SHOOT_REVEAL_S - the gun may answer.
    enemy.lastFireSim = simNow();
    step(room, 20);
    expect(w.msgs.filter((m: ServerMessage) => m.type === 'turretShot').length).toBeGreaterThan(0);
    // Window lapses - the gun goes blind again mid-fight.
    simNowAdvance(6000);
    w.msgs.length = 0;
    step(room, 80);
    expect(w.msgs.filter((m: ServerMessage) => m.type === 'turretShot').length).toBe(0);
  });
});
