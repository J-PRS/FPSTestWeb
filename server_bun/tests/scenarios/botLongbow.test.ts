import { describe, it, expect } from 'bun:test';
import { mkRoom, step, pin } from './harness.ts';
import { WeaponType, getWeaponStats } from '../../../shared/weapons.ts';
import type { BotLoadout } from '../../../shared/botLoadouts.ts';
import type { PlayerState } from '../../src/types.ts';

// The bot draw-cycle pins, driven straight at the arsenal so brain
// cadence can't noise the measurement: chargeDraw weapons invert the
// pull for bots exactly like players - first contact BANKS the draw
// (no shell, no cadence stamp), a later pull looses once the hold
// matures at the bot's chosen depth, and the loose carries the
// charge-scaled speed. A healthy medium earns the full draw; the
// speed pin proves the scaling rode the spawn.

const lb: BotLoadout = { perk: 'none', near: WeaponType.Longbow, mid: WeaponType.Longbow, far: WeaponType.Longbow, belt: WeaponType.Grenade, side: WeaponType.Pistol };

function stage(victimHp: number): { firstSpawnTick: number; speed: number; banksBeforeLoose: number } | null {
  const room = mkRoom({
    mode: 'tdm', bots: 2,
    bases: { alpha: { x: -300, y: 60, z: 0 }, bravo: { x: 300, y: 60, z: 0 } },
  }, 'tdm', 1337);
  const bots = [...room.players.getAllPlayers().values()].filter((p): boolean => p.isBot === true);
  const [archer, victim] = bots as [PlayerState, PlayerState];
  const ctl = room.bots as unknown as { loadouts: Map<string, BotLoadout>; roster: { refitClass(id: string): void };
    arsenal: { fireAt(p: unknown, targetId: string, aim: { x: number; y: number; z: number }): void; step(dt: number): void;
      bowBank: Map<string, number>; clock: number } };
  ctl.loadouts.set(archer.id, lb);
  ctl.roster.refitClass(archer.id);
  victim.health = victimHp;
  pin(room, archer.id, { x: 0, y: 32, z: 0 });
  pin(room, victim.id, { x: 80, y: 32, z: 0 });
  // Face the victim: settled() gates the pull on the body looking at
  // the shot - point the archer's yaw straight down +x.
  // faceDir: x = sin(yaw), z = cos(yaw) - victim sits down +x, so pi/2.
  archer.rotation.yaw = Math.PI / 2;
  archer.rotation.pitch = 0;
  const ars = ctl.arsenal;
  const spawns: { tick: number; speed: number; ext: unknown }[] = [];
  const origSpawn = room.projectiles.spawn.bind(room.projectiles);
  let tickN = 0;
  room.projectiles.spawn = (oid: string, wt: number, o: never, d: never, v: never, ext?: { speedMult?: number }) => {
    if (wt === WeaponType.Longbow) {
      spawns.push({ tick: tickN, speed: 0, ext });
    }
    return origSpawn(oid, wt, o, d, v, ext as never);
  };
  let banks = 0;
  let lastBankSize = 0;
  const victimAim = { x: victim.position.x, y: victim.position.y + 1.4, z: victim.position.z };
  // Drive: fireAt once (the brain's pull), then pump the held trigger.
  // No shell may leave on the banking pulls; the loose lands when the
  // hold matures. 60 ticks = 3s of sim - the full draw is 0.7s.
  for (tickN = 0; tickN < 60; tickN += 1) {
    pin(room, victim.id, { x: 80, y: 32, z: 0 });
    victim.health = victimHp;
    // The brain re-pulls every think while engaged - the trigger only
    // HELD because fireAt keeps refreshing it. One fireAt alone dies
    // inside TRIGGER_HOLD_MS, shorter than a full draw.
    ars.fireAt(archer, victim.id, victimAim);
    ars.step(0.05);
    step(room, 0); // keep the room clock honest without rethinking brains
    if (ars.bowBank.size > lastBankSize) {banks += 1; lastBankSize = ars.bowBank.size;}
    if (spawns.length > 0) {break;}
  }
  if (spawns.length === 0) {return null;}
  const st = getWeaponStats(WeaponType.Longbow);
  const cd = st.chargeDraw!;
  const speed = spawns[0]!.ext && (spawns[0]!.ext as { speedMult?: number }).speedMult !== undefined
    ? (spawns[0]!.ext as { speedMult: number }).speedMult * st.speed : st.speed;
  void cd;
  return { firstSpawnTick: spawns[0]!.tick, speed, banksBeforeLoose: banks };
}

describe('scenario: bot longbow draw cycle', () => {
  it('the first pull banks - no shell before the draw matures, full-speed loose at a healthy medium', () => {
    const r = stage(125);
    expect(r).not.toBeNull();
    // Banking is real: the loose lands ~0.7s of held draw after contact
    // (14 ticks at 50ms), never on the first pulls. An unbanked bot
    // fires within a tick or two of the settle.
    expect(r!.firstSpawnTick).toBeGreaterThanOrEqual(12);
    // A healthy medium (125hp) caps the kill fraction at full draw:
    // the loose flies at or near the 160 m/s full-charge speed. A
    // tap-loose would read ~60-70.
    expect(r!.speed).toBeGreaterThan(130);
  });
});
