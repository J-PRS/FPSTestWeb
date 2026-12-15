import { describe, expect, it } from 'bun:test';
import { mkRoom, pin, freeze, step } from './harness.ts';

// Sheep meter: pedestrian play fills it, a full meter just clamps (it's
// a readout, not a lever), respawn and silenced bots get a clean slate.
describe('sheep meter', () => {
  it('a full meter clamps at 100 - no launch, no reset', () => {
    const room = mkRoom({ bots: 1 });
    const id = 'BOT-VEKTOR-01';
    // Ground-height pin: the flat field tops out at ~29.4m - a 60m pin now
    // reads as 30m of stored potential energy (the meter counts KE+PE).
    pin(room, id, { x: 0, y: 31, z: 0 });
    room.bots.debugSetSheep(id, 99.9);
    step(room, 3);
    expect(room.bots.sheepOf(id)).toBe(100);
  });

  it('a parked bot at altitude still accrues - potential requires motion', () => {
    const room = mkRoom({ bots: 1 });
    const bots = room.bots as unknown as {
      sheep: { check(id: string, p: unknown, m: unknown, now: number): void; of(id: string): number };
    };
    // 30m above ground, zero velocity: before the motion gate this read
    // as ~150 J/kg of "banked potential" → bonusSpeed 17 → tribesing →
    // the meter drained instead of filling and sleepers stayed at 0.
    const p = { position: { x: 0, y: 90, z: 0 }, velocity: { x: 0, y: 0, z: 0 } };
    const parked = { out: { dest: { x: 0, y: 90, z: 0 } }, airborne: false, hasDest: false, dt: 1, height: 30 };
    bots.sheep.check('BOT-VEKTOR-01', p, parked, 0);
    expect(bots.sheep.of('BOT-VEKTOR-01')).toBeGreaterThanOrEqual(18);
  });

  it('a moving bot at altitude banks the potential it is converting', () => {
    const room = mkRoom({ bots: 1 });
    const bots = room.bots as unknown as {
      sheep: { check(id: string, p: unknown, m: unknown, now: number): void; of(id: string): number };
    };
    const p = { position: { x: 0, y: 90, z: 0 }, velocity: { x: 30, y: -10, z: 0 } };
    const diving = { out: {}, airborne: true, hasDest: false, dt: 1, height: 30 };
    room.bots.debugSetSheep('BOT-VEKTOR-01', 60); // meters spawn at 100 now
    bots.sheep.check('BOT-VEKTOR-01', p, diving, 0);
    expect(bots.sheep.of('BOT-VEKTOR-01')).toBeLessThan(60); // tribesing - drains, never charges
  });

  it('a thinking bot that stays Tribes-ing never fills the meter', () => {
    const room = mkRoom({ bots: 1 });
    const id = 'BOT-VEKTOR-01';
    step(room, 40); // ~2 sim-seconds of wandering
    expect(room.bots.sheepOf(id)).toBeLessThan(100);
  });

  it('silenced bots never accrue - a frozen body is a prop, not a sheep', () => {
    const room = mkRoom({ bots: 1 });
    const id = 'BOT-VEKTOR-01';
    freeze(room, id, { x: 0, y: 60, z: 0 });
    // Untouched meters read the unproven default (100) - pin it low so
    // "stays flat" is the assertion, not the default itself.
    room.bots.debugSetSheep(id, 0);
    step(room, 40);
    expect(room.bots.sheepOf(id)).toBe(0);
  });

  it('the coverage window debits a bot that claims a destination but goes nowhere', () => {
    const room = mkRoom({ bots: 1 });
    const bots = room.bots as unknown as {
      coverageDebit(id: string, p: { position: { x: number; y: number; z: number } }, hasDest: boolean, simMs: number): number;
    };
    const p = { position: { x: 0, y: 60, z: 0 } };
    let debit = 0;
    for (let t = 0; t <= 5000; t += 100) {debit = bots.coverageDebit('BOT-VEKTOR-01', p, true, t);}
    expect(debit).toBe(20); // 5s window elapsed, zero real displacement
  });

  it('covering ground clears the window - speed-check squeakers included', () => {
    const room = mkRoom({ bots: 1 });
    const bots = room.bots as unknown as {
      coverageDebit(id: string, p: { position: { x: number; y: number; z: number } }, hasDest: boolean, simMs: number): number;
    };
    const p = { position: { x: 0, y: 60, z: 0 } };
    let debit = -1;
    for (let t = 0; t <= 5000; t += 100) {
      p.position.x += 10; // 100 m/s of honest travel - 500m over the window
      debit = bots.coverageDebit('BOT-VEKTOR-01', p, true, t);
    }
    expect(debit).toBe(0);
  });

  it('ignoring a visible enemy charges the meter fast', () => {
    const room = mkRoom({ bots: 1 });
    const bots = room.bots as unknown as {
      sheep: { check(id: string, p: unknown, m: unknown, now: number): void; of(id: string): number };
    };
    const p = { position: { x: 0, y: 60, z: 0 }, velocity: { x: 0, y: 0, z: 0 } };
    // Dest 50m out - a post under 14m away would qualify for the
    // trickle rate and mask the pedestrian charge under test.
    const idle = { out: { dest: { x: 50, y: 60, z: 0 } }, airborne: false, hasDest: true, foe: true, dt: 1 };
    room.bots.debugSetSheep('BOT-VEKTOR-01', 0); // meters spawn at 100 now
    bots.sheep.check('BOT-VEKTOR-01', p, idle, 0);
    // 1s of ignoring = idle debit (9) + foe charge (40) - the foe term
    // alone fills a meter in ~2.5s.
    expect(bots.sheep.of('BOT-VEKTOR-01')).toBeGreaterThanOrEqual(45);
  });

  it('firing at the visible enemy never charges the foe debit', () => {
    const room = mkRoom({ bots: 1 });
    const bots = room.bots as unknown as {
      sheep: { check(id: string, p: unknown, m: unknown, now: number): void; of(id: string): number };
    };
    const p = { position: { x: 0, y: 60, z: 0 }, velocity: { x: 0, y: 0, z: 0 } };
    const firing = { out: { dest: { x: 10, y: 60, z: 0 }, fire: { targetId: 'p2', aim: { x: 5, y: 60, z: 0 } } }, airborne: false, hasDest: true, foe: true, dt: 1 };
    room.bots.debugSetSheep('BOT-VEKTOR-01', 0); // meters spawn at 100 now
    bots.sheep.check('BOT-VEKTOR-01', p, firing, 0);
    expect(bots.sheep.of('BOT-VEKTOR-01')).toBeLessThanOrEqual(10); // only the idle debit, no foe charge
  });

  it('the human foe cone ignores only enemies truly behind the facing direction', () => {
    const room = mkRoom({ bots: 1 });
    const bots = room.bots as unknown as {
      humanFoeNear(id: string, p: { position: { x: number; y: number; z: number }; rotation: { yaw: number }; team?: string }, players: Map<string, { position: { x: number; y: number; z: number }; team?: string; isDead?: boolean }>): boolean;
    };
    const me = { position: { x: 0, y: 60, z: 0 }, rotation: { yaw: 0 }, team: 'alpha' }; // yaw 0 faces +z
    const players = new Map([
      ['enemy', { position: { x: 0, y: 60, z: -10 }, team: 'bravo' }],
    ]);
    expect(bots.humanFoeNear('me', me, players)).toBe(false); // dead astern: outside the 113deg cone
    players.get('enemy')!.position = { x: 10, y: 60, z: 0 };
    expect(bots.humanFoeNear('me', me, players)).toBe(true); // beam-on passes the negative cone threshold
    players.get('enemy')!.position = { x: 10, y: 60, z: -10 };
    expect(bots.humanFoeNear('me', me, players)).toBe(false); // 45deg behind the side line is too far back
  });

  it('death and respawn reset the meter', () => {
    const room = mkRoom({ bots: 1 });
    const id = 'BOT-VEKTOR-01';
    pin(room, id, { x: 0, y: 60, z: 0 });
    room.bots.debugSetSheep(id, 55);
    const p = room.players.getPlayer(id)!;
    room.players.applyDamage(id, 9999);
    p.isDead = true;
    step(room, 1);
    p.isDead = false; // respawn path: deadSet removal clears the slate
    p.position = { x: 0, y: 60, z: 0 };
    step(room, 1);
    // The reset reads as the fresh-life default - unproven = 100.
    expect(room.bots.sheepOf(id)).toBe(100);
  });
});
