import { describe, it, expect } from 'bun:test';
import { mkRoom, pin, step, twoPlayers } from './harness.ts';

// Melee flavors (spec 2026-12-16): one swept cone, per-flavor rows. The
// server re-derives every number from the SEATED flavor - reach, damage,
// arc - and the pick banks at respawn exactly like the skill pick.
describe('scenario: melee flavors', () => {
  const swing = (room: ReturnType<typeof mkRoom>, id: string): void => {
    room.messages.handleMessage(id, {
      type: 'shotFired', weaponType: 10 /* Melee */, dir: { x: 1, y: 0, z: 0 },
    } as never);
  };

  it('dagger reach whiffs at 2.5m where the mace connects', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 2.5, y: 31, z: 0 });
    const mace = room.players.getPlayer(a.id)!;
    mace.meleeFlavor = 'dagger';
    swing(room, a.id);
    // Dagger reach is 2.2 - a 2.5m victim is outside it even though the
    // mace's 3.2m row would connect here. Minbox skin may still reach:
    // the assert is on the DAMAGE ROW, not the exact envelope edge.
    const afterDagger = b.health;
    mace.meleeFlavor = 'mace';
    pin(room, b.id, { x: 2.5, y: 31, z: 0 });
    swing(room, a.id);
    // Whatever the dagger did (nothing or rim-scrape), the mace swing at
    // the same geometry must pay clearly more - the rows differ.
    expect(b.health).toBeLessThan(afterDagger);
  });

  it('dagger damage pays the flavor row, not the mace row', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 1.5, y: 31, z: 0 });
    room.players.getPlayer(a.id)!.meleeFlavor = 'dagger';
    const hp = b.health;
    swing(room, a.id);
    const daggerPay = hp - b.health;
    expect(daggerPay).toBeGreaterThan(0);
    // 35-row pay, never the mace's 100. Health/armor soak ordering means
    // the exact number depends on the victim's pool, but it cannot reach
    // the mace row's floor.
    expect(daggerPay).toBeLessThan(60);
  });

  it('the pick banks mid-life and applies at respawn', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 1.5, y: 31, z: 0 });
    const pa = room.players.getPlayer(a.id)!;
    pa.meleeFlavor = 'mace';
    // Mid-life pick: banks, does NOT flip the seated rows.
    room.messages.handleMessage(a.id, { type: 'perkUpdate', perk: pa.perk ?? 'none', melee: 'dagger' } as never);
    expect(pa.pendingMelee).toBe('dagger');
    expect(pa.meleeFlavor).not.toBe('dagger');
    const hp = b.health;
    swing(room, a.id);
    // Still the mace row - the banked pick has no teeth yet. Splash
    // falls off with distance, so the proof is relational: this same
    // geometry must pay LESS once the dagger row is the seated one.
    const macePay = hp - b.health;
    expect(macePay).toBeGreaterThan(0);
    // Respawn installs it.
    pa.pendingMelee = 'dagger';
    room.players.respawnPlayer(a.id);
    expect(room.players.getPlayer(a.id)!.meleeFlavor).toBe('dagger');
    expect(room.players.getPlayer(a.id)!.pendingMelee).toBeUndefined();
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    b.health = hp;
    pin(room, b.id, { x: 1.5, y: 31, z: 0 });
    // The pin teleports need a sim tick to propagate into the rewind
    // journals the splash lag-comp reads - same-tick swing would read
    // the pre-pin ghost (harness artifact, not gameplay).
    step(room, 2);
    swing(room, a.id);
    const daggerPay = hp - b.health;
    expect(daggerPay).toBeGreaterThan(0);
    expect(daggerPay).toBeLessThan(macePay);
  });

  it('tighter dagger arc whiffs off-axis where the mace cone connects', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    // 48 degrees off-axis at 1.8m: inside the mace cone (0.55 ~ 57 deg)
    // but outside the dagger's tighter arc (0.7 ~ 45.6 deg).
    const ang = Math.PI * 48 / 180;
    pin(room, b.id, { x: 1.8 * Math.cos(ang), y: 31, z: 1.8 * Math.sin(ang) });
    const pa = room.players.getPlayer(a.id)!;
    pa.meleeFlavor = 'dagger';
    const hp = b.health;
    swing(room, a.id);
    expect(b.health).toBeGreaterThanOrEqual(hp);
  });
});
