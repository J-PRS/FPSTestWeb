import { describe, it, expect } from 'bun:test';
import { PlayerManager } from '../../src/PlayerManager.ts';
import { CombatHandler } from '../../src/CombatHandler.ts';
import type { ServerMessage } from '../../../shared/protocol.ts';

// The alive-seat gate on the respawn fire: respawnPlayer has no isDead
// check of its own, so any stale timer/press firing while the seat is
// alive used to reseat a mid-combat player and broadcast a phantom
// playerRespawn (the live avalanche dump: 5-6 respawns per bot in
// 400ms). The gate drops those fires at the funnel.
describe('scenario: respawn alive-seat gate', () => {
  const mk = (): { pm: PlayerManager; combat: CombatHandler; sent: ServerMessage[] } => {
    const sent: ServerMessage[] = [];
    const pm = new PlayerManager();
    const combat = new CombatHandler(pm, (m): void => { sent.push(m as ServerMessage); }, () => {});
    return { pm, combat, sent };
  };

  it('a fire landing on an alive seat broadcasts nothing', () => {
    const { pm, combat, sent } = mk();
    pm.addPlayer('p1');
    expect(pm.getPlayer('p1')!.isDead).toBe(false);
    const respawner = (combat as unknown as {
      respawner: { schedule(id: string): void; tick(now: number): void };
    }).respawner;
    // Stale timer scenario: schedule against a seat that is (or becomes)
    // alive before the deadline - the fire must drop, not reseat.
    respawner.schedule('p1');
    respawner.tick(Number.MAX_SAFE_INTEGER / 2);
    expect(sent.filter((m) => m.type === 'playerRespawn')).toHaveLength(0);
    expect(pm.getPlayer('p1')!.isDead).toBe(false);
  });

  it('a dead seat still respawns through the same tick path', () => {
    const { pm, combat, sent } = mk();
    pm.addPlayer('p1'); pm.breakShield('p1');
    for (let i = 0; i < 4; i++) {
      combat.handleEnvironmentDamage('p1', { type: 'environmentDamage', amount: 50 });
    }
    expect(pm.getPlayer('p1')!.isDead).toBe(true);
    const respawner = (combat as unknown as {
      respawner: { tick(now: number): void };
    }).respawner;
    respawner.tick(Number.MAX_SAFE_INTEGER / 2);
    expect(sent.filter((m) => m.type === 'playerRespawn')).toHaveLength(1);
    expect(pm.getPlayer('p1')!.isDead).toBe(false);
  });
});
