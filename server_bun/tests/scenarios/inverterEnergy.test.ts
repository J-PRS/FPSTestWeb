import { describe, it, expect } from 'bun:test';
import { WeaponType } from '../../../shared/weapons.ts';
import { SimJournal } from '../../src/simJournal.ts';
import { mkRoom, step, pin, freeze, watch } from './harness.ts';

// Inverter: every damage instance that lands on another player tops the
// shooter's shadow tank by the perk rate (+1). The journal is the
// assertion surface: continuous regen never journals, only grant/drain
// events do - so a non-drain energy event of exactly 1 per playerHit is
// proof clean of the 8/s regen noise floor.
describe('scenario: inverter energy-per-hit', () => {
  const fireAt = (room: ReturnType<typeof mkRoom>, shooter: string, z: number): void => {
    room.projectiles.spawn(shooter, WeaponType.PlasmaGun,
      { x: 0, y: 32, z }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
  };

  it('each landed hit journals exactly one +1 energy grant to the shooter', () => {
    const room = mkRoom({ bots: 2 });
    room.moveSim.journal = new SimJournal();
    const w = watch(room);
    const bots = [...room.players.getAllPlayers().values()].filter((p) => p.isBot);
    const [shooter, target] = bots;
    freeze(room, shooter!.id, { x: 0, y: 32, z: 0 });
    freeze(room, target!.id, { x: 20, y: 32, z: 0 });
    shooter!.perk = 'inverter';
    fireAt(room, shooter!.id, 0);
    for (let i = 0; i < 200; i++) {
      pin(room, target!.id, { x: 20, y: 32, z: 0 });
      step(room, 1);
      if (w.count('playerHit') > 0) break;
    }
    expect(w.count('playerHit')).toBe(1);
    const grants = room.moveSim.journal!.events.filter(
      (e) => e.kind === 'energy' && e.pid === shooter!.id && !e.drain && e.amount === 1);
    expect(grants).toHaveLength(1);
  });

  it('no perk - no grant events, even with the hit landing', () => {
    const room = mkRoom({ bots: 2 });
    room.moveSim.journal = new SimJournal();
    const w = watch(room);
    const bots = [...room.players.getAllPlayers().values()].filter((p) => p.isBot);
    const [shooter, target] = bots;
    freeze(room, shooter!.id, { x: 0, y: 32, z: 0 });
    freeze(room, target!.id, { x: 20, y: 32, z: 0 });
    shooter!.perk = 'recon';
    fireAt(room, shooter!.id, 0);
    for (let i = 0; i < 200; i++) {
      pin(room, target!.id, { x: 20, y: 32, z: 0 });
      step(room, 1);
      if (w.count('playerHit') > 0) break;
    }
    expect(w.count('playerHit')).toBe(1);
    const grants = room.moveSim.journal!.events.filter(
      (e) => e.kind === 'energy' && e.pid === shooter!.id && !e.drain);
    expect(grants).toHaveLength(0);
  });

  it('the grant caps at the tank ceiling instead of overfilling', () => {
    const room = mkRoom({ bots: 2 });
    const w = watch(room);
    const bots = [...room.players.getAllPlayers().values()].filter((p) => p.isBot);
    const [shooter, target] = bots;
    freeze(room, shooter!.id, { x: 0, y: 32, z: 0 });
    freeze(room, target!.id, { x: 20, y: 32, z: 0 });
    shooter!.perk = 'inverter';
    // Full tank: grantEnergy clamps - the hit must not push past 60.
    fireAt(room, shooter!.id, 0);
    for (let i = 0; i < 200; i++) {
      pin(room, target!.id, { x: 20, y: 32, z: 0 });
      step(room, 1);
      if (w.count('playerHit') > 0) break;
    }
    expect(w.count('playerHit')).toBe(1);
    expect(room.moveSim.energyOf(shooter!.id)!).toBeLessThanOrEqual(60);
  });
});
