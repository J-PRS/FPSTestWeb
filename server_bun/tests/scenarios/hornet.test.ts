import { describe, it, expect } from 'bun:test';
import { mkRoom, freeze, watch, twoPlayers, step } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import type { ServerMessage } from '../../../shared/protocol.ts';

// Hornet victim-chain: the light-only infiltrator sticker. Charges
// stick and sit ARMED - no fuse. The reload key is the detonator: one
// press pops every live charge, and sticks on the SAME victim merge
// into one amplified blast (stickAmp 1 curve: exact 20n^2 victim pay).
// These tests pin the whole design card: no auto-pop, detonation on
// the reload intent, victim-grouping (terrain sticks nearby do NOT
// count), the amp damage math, the light-class lock, and the magazine.
// Geometry mirrors bombard.test.ts: heightfield at 60, shooter eye
// 61.1, victim capsule center ~61.1 at 10m - the flat line crosses the
// capsule axis. dt stays at the 0.05 harness default: at 120 m/s a
// hornet shell jumps 6m per tick even there, so coarser steps tunnel
// clean through a victim capsule.

const fire = (room: unknown, id: string, dir?: { x: number; y: number; z: number }): void => {
  (room as { messages: { handleMessage: (a: string, b: unknown) => void } }).messages.handleMessage(id, {
    type: 'shotFired', dir: dir ?? { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 61.1, z: 0 },
    weaponType: WeaponType.Hornet,
  } as never);
};

const detonate = (room: unknown, id: string): void => {
  (room as { messages: { handleMessage: (a: string, b: unknown) => void } }).messages.handleMessage(id, {
    type: 'reload', weaponType: WeaponType.Hornet,
  } as never);
};

interface TestPlayer { id: string; health: number; maxHealth: number; armorClass?: string }

const setup = (): { room: ReturnType<typeof mkRoom>; a: TestPlayer; b: TestPlayer } => {
  const room = mkRoom({ bots: 2 }, 'dm');
  const [a, b] = twoPlayers(room);
  freeze(room, a.id, { x: 0, y: 61.1, z: 0 });
  freeze(room, b.id, { x: 10, y: 62, z: 0 });
  room.players.getPlayer(a.id)!.armorClass = 'light';
  const pb = room.players.getPlayer(b.id)!;
  // Deep pool so the amp line never clips at the victim's health floor.
  pb.maxHealth = 500;
  pb.health = 500;
  return { room, a: a as TestPlayer, b: pb as unknown as TestPlayer };
};

describe('scenario: hornet victim chain', () => {
  it('a stuck charge never pops itself - the reload press is the only trigger', () => {
    const { room, a, b } = setup();
    const w = watch(room);
    const hp = b.health;
    fire(room, a.id);
    step(room, 60); // 3s of sim - under the old fuse design it would have popped twice over
    expect(w.count('projectileDestroyed')).toBe(0); // still sitting armed
    expect(b.health).toBe(hp); // no damage without the pull
    detonate(room, a.id);
    step(room, 10);
    expect(w.count('projectileDestroyed')).toBe(1);
    const paid = hp - b.health;
    // Base bite: 20 nominal, banded down by blast-center offset.
    expect(paid).toBeGreaterThan(8);
    expect(paid).toBeLessThan(30);
  });

  it('three sticks on one victim merge into ONE amplified blast, not three pops', () => {
    const { room, a, b } = setup();
    const hp = b.health;
    for (let i = 0; i < 3; i += 1) {
      fire(room, a.id);
      step(room, 6); // 0.3s spacing - just past the 0.25s refire
    }
    step(room, 4); // let the last stick attach
    detonate(room, a.id);
    step(room, 10);
    const paid = hp - b.health;
    // 3x amp = 20n^2 = 180 flat - the merge centers the blast on the
    // victim's live pivot and compensates the inner band, so the stuck
    // victim takes the exact curve figure (the 2/3/4 kill breakpoints
    // ARE the design). Towers over the 3x20=60 un-merged arithmetic a
    // plain chain would pay, and a 500hp pool victim keeps the decimal
    // honest.
    expect(paid).toBeGreaterThan(170);
    expect(paid).toBeLessThan(190);
  });

  it('a stick on the victim plus one on the ground beside them does NOT amplify', () => {
    const { room, a, b } = setup();
    const hp = b.health;
    fire(room, a.id); // into the victim
    step(room, 6);
    fire(room, a.id, { x: 0.5, y: -0.5, z: 1 }); // lobbed wide into the dirt
    step(room, 8);
    detonate(room, a.id);
    step(room, 10);
    const paid = hp - b.health;
    // Victim-stuck pops solo for the base bite; the ground charge's
    // small pop may graze but must NOT double the payment. A merged
    // 2x amp would pay ~52 - anything near that convicts.
    expect(paid).toBeLessThan(45);
  });

  it('a refilled mag still carries the detonator press - old charges stay commanded', () => {
    const { room, a, b } = setup();
    const w = watch(room);
    const hp = b.health;
    fire(room, a.id);
    step(room, 6);
    // Death/respawn and station refits both clear the pool back to full.
    // The charges themselves survive that transition; the trigger must too.
    room.players.getPlayer(a.id)!.ammoPool.clear();
    detonate(room, a.id);
    step(room, 10);
    expect(w.count('projectileDestroyed')).toBe(1);
    expect(b.health).toBeLessThan(hp);
  });

  it('medium and heavy frames cannot fire it - the light lock holds', () => {
    const room = mkRoom({ bots: 2 }, 'dm');
    const w = watch(room);
    const [a] = twoPlayers(room);
    freeze(room, a.id, { x: 0, y: 61.1, z: 0 });
    const sent: Array<[string, ServerMessage]> = [];
    room.connections.sendToPlayer = (pid, m) => { sent.push([pid, m]); };
    room.players.getPlayer(a.id)!.armorClass = 'medium';
    fire(room, a.id);
    expect(sent.filter(([pid]) => pid === a.id).filter(([, m]) => m.type === 'shotRejected').length).toBe(1);
    expect(w.count('projectileCreated')).toBe(0);
    room.players.getPlayer(a.id)!.armorClass = 'light';
    fire(room, a.id);
    expect(w.count('projectileCreated')).toBe(1);
  });

  it('the magazine runs dry after six and the trigger eats air', () => {
    const { room, a } = setup();
    const w = watch(room);
    for (let i = 0; i < 8; i += 1) {
      fire(room, a.id);
      step(room, 6); // 0.3s spacing - legal cadence, no reload completes in-window
    }
    // Six in the mag - the 7th/8th pulls are dry.
    expect(w.count('projectileCreated')).toBeLessThanOrEqual(6);
  });
});
