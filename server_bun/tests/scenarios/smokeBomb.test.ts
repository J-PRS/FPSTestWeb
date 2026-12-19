import { describe, it, expect } from 'bun:test';
import { SMOKE_CLOAK_S, WeaponType, beltThrowCost } from '../../../shared/weapons.ts';
import { BOT_LOADOUTS, type BotLoadout } from '../../../shared/botLoadouts.ts';
import { simMs } from '../../src/simClock.ts';
import { BotArsenal, type BotBody } from '../../src/botArsenal.ts';
import { mkRoom, step, pin, freeze } from './harness.ts';
import type { Room } from '../../src/Room.ts';

function staged(): Room {
  const room = mkRoom({}, 'tdm');
  room.players.addPlayer('shooter', 'alpha', 'none', 'medium');
  room.players.addPlayer('mate', 'alpha', 'none', 'medium');
  room.players.addPlayer('foe', 'bravo', 'none', 'medium');
  room.players.addPlayer('far', 'alpha', 'none', 'medium');
  pin(room, 'shooter', { x: -8, y: 31, z: 0 });
  pin(room, 'mate', { x: 0, y: 31, z: 2 });
  pin(room, 'foe', { x: 0, y: 31, z: -2 });
  pin(room, 'far', { x: 12, y: 31, z: 0 });
  return room;
}

function blast(room: Room): void {
  room.messages.serverBlast('shooter', { x: 0, y: 30, z: 0 }, WeaponType.SmokeBomb, null);
}

describe('scenario: smoke bomb cloak', () => {
  it('hides self and allies inside the radius until the timed grant lapses', () => {
    const room = staged();
    blast(room);

    expect(room.players.getPlayer('shooter')!.smokeUntil ?? 0).toBeGreaterThan(0);
    expect(room.players.getPlayer('mate')!.smokeUntil ?? 0).toBeGreaterThan(0);
    expect(room.players.getPlayer('foe')!.smokeUntil ?? 0).toBe(0);
    expect(room.players.getPlayer('far')!.smokeUntil ?? 0).toBe(0);
    expect(room.cloakHiddenOf('shooter')).toBe(true);
    expect(room.cloakHiddenOf('mate')).toBe(true);
    expect(room.cloakHiddenOf('foe')).toBe(false);

    step(room, Math.ceil(SMOKE_CLOAK_S / 0.05));
    expect(room.cloakHiddenOf('shooter')).toBe(false);
    expect(room.cloakHiddenOf('mate')).toBe(false);
  });

  it('any later shot clears the grant permanently', () => {
    const room = staged();
    blast(room);
    const shooter = room.players.getPlayer('shooter')!;
    expect(shooter.smokeUntil ?? 0).toBeGreaterThan(0);

    room.events.emit({ type: 'fire', playerId: 'shooter' });
    expect(shooter.smokeUntil).toBe(simMs(0));
    expect(room.cloakHiddenOf('shooter')).toBe(false);
  });

  it('pops on first terrain contact instead of bouncing to the fuse', () => {
    const room = staged();
    const id = room.projectiles.spawn('shooter', WeaponType.SmokeBomb,
      { x: 0, y: 31, z: 0 }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 0 });
    expect(id).not.toBeNull();
    step(room, 6); // 0.3s - well under the 1.5s fuse
    expect(room.players.getPlayer('shooter')!.smokeUntil ?? 0).toBeGreaterThan(0);
  });

  it('skips flag carriers but still cloaks other friendlies in radius', () => {
    const room = mkRoom({
      mode: 'ctf', bots: 0,
      bases: { alpha: { x: -70, y: 60, z: 0 }, bravo: { x: 70, y: 60, z: 0 } },
    }, 'ctf');
    room.players.addPlayer('shooter', 'alpha', 'none', 'medium');
    room.players.addPlayer('carrier', 'alpha', 'none', 'medium');
    room.players.addPlayer('mate', 'alpha', 'none', 'medium');
    room.players.addPlayer('foe', 'bravo', 'none', 'medium');
    room.players.getPlayer('carrier')!.position = { ...room.flags!.flags.get('bravo')!.pos };
    room.tickFlags(0.05);
    expect(room.flags!.flags.get('bravo')!.carrier).toBe('carrier');

    pin(room, 'shooter', { x: -8, y: 31, z: 0 });
    pin(room, 'carrier', { x: 0, y: 31, z: 0 });
    pin(room, 'mate', { x: 0, y: 31, z: 2 });
    pin(room, 'foe', { x: 0, y: 31, z: -2 });
    blast(room);

    expect(room.players.getPlayer('shooter')!.smokeUntil ?? 0).toBeGreaterThan(0);
    expect(room.players.getPlayer('mate')!.smokeUntil ?? 0).toBeGreaterThan(0);
    expect(room.players.getPlayer('carrier')!.smokeUntil ?? 0).toBe(0);
    expect(room.players.getPlayer('foe')!.smokeUntil ?? 0).toBe(0);
    expect(room.cloakHiddenOf('carrier')).toBe(false);
  });

  it('a smoke-belt bot throws on itself, cloaks, and a later lob breaks it', () => {
    const room = mkRoom({}, 'tdm');
    room.players.addPlayer('bot', 'alpha', 'none', 'medium', true);
    room.players.addPlayer('mate', 'alpha', 'none', 'medium');
    room.players.addPlayer('foe', 'bravo', 'none', 'medium');
    freeze(room, 'bot', { x: -8, y: 31, z: 0 });
    pin(room, 'mate', { x: -8, y: 31, z: 4 });
    pin(room, 'foe', { x: 0, y: 31, z: -2 });
    const lo: BotLoadout = { ...BOT_LOADOUTS[0]!, belt: WeaponType.SmokeBomb };
    const loadouts = new Map([['bot', lo]]);
    const arsenal = new BotArsenal(room, loadouts, () => null);
    const body: BotBody = {
      id: 'bot', position: { x: -8, y: 31, z: 0 },
      // A moving thrower: smoke's inherit:0 must keep the launch pure
      // aim, or half the ski run's velocity slides the pop out of the
      // 10m cloak radius.
      velocity: { x: 10, y: 0, z: 0 }, armorClass: 'medium', rotation: { yaw: 0 },
    };
    const bot = room.players.getPlayer('bot')!;
    const charges = bot.beltCharges;

    // The self-aimed pop lands ~6m out - inside the bot's own 10m cloak
    // radius, but inside the self-blast veto's envelope too. A
    // zero-payload throw must not be refused for "self-fragging".
    arsenal.throwBelt(body);
    expect(bot.beltCharges).toBe(charges - beltThrowCost(WeaponType.SmokeBomb));
    const projs: Map<string, { p: { vel: { x: number; y: number; z: number } } }> =
      (room.projectiles as unknown as { projs: Map<string, { p: { vel: { x: number; y: number; z: number } } }> }).projs;
    const launch = [...projs.values()][0]!.p.vel;
    expect(Math.hypot(launch.x, launch.y, launch.z)).toBeCloseTo(35, 0);
    step(room, 20);
    expect(bot.smokeUntil ?? 0).toBeGreaterThan(0);
    expect(room.cloakHiddenOf('bot')).toBe(true);
    expect(room.cloakHiddenOf('mate')).toBe(true);
    expect(room.cloakHiddenOf('foe')).toBe(false);

    // Parity with the human fire claim: a later belt throw is a shot and
    // kills the grant outright. The grenade lobs long - a close pop would
    // (correctly) die to the self-frag veto before reaching the stamp.
    loadouts.set('bot', { ...lo, belt: WeaponType.Grenade });
    expect(arsenal.lobAt(body, { x: -8, y: 31, z: 45 })).toBe(true);
    expect(bot.smokeUntil).toBe(simMs(0));
    expect(bot.lastFireSim).toBeGreaterThan(0);
  });
});
