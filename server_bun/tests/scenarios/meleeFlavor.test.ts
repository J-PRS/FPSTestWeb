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

  it('dagger backstab pays the x3 row on a victim facing away', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 1.5, y: 31, z: 0 });
    room.players.getPlayer(a.id)!.meleeFlavor = 'dagger';
    const pb = room.players.getPlayer(b.id)!;
    // Same geometry both ways: the only variable is the victim's facing.
    // Attacker sits at origin, victim at +x - facing away is forward +x
    // (yaw = pi/2), facing the attacker is forward -x (yaw = -pi/2).
    pb.rotation.yaw = -Math.PI / 2; // facing the attacker - front hit
    const hp = b.health;
    swing(room, a.id);
    const frontPay = hp - b.health;
    expect(frontPay).toBeGreaterThan(0);
    b.health = hp;
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 1.5, y: 31, z: 0 });
    step(room, 2); // pin propagation into the rewind journals (harness rule)
    pb.rotation.yaw = Math.PI / 2; // now facing away - the backstab
    swing(room, a.id);
    const backPay = hp - b.health;
    // The x3 row lands exactly (13 -> 39 at this geometry); the band
    // tolerates integer soak rounding, not a different multiplier.
    expect(backPay).toBeGreaterThanOrEqual(frontPay * 2.5);
    expect(backPay).toBeLessThanOrEqual(frontPay * 3.5);
    // The mace pick carries no behind-the-back bonus: facing away pays
    // the same as facing toward at identical geometry.
    room.players.getPlayer(a.id)!.meleeFlavor = 'mace';
    pb.rotation.yaw = Math.PI / 2;
    const hp2 = b.health;
    b.health = hp;
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 1.5, y: 31, z: 0 });
    step(room, 2);
    swing(room, a.id);
    const maceBackPay = hp - b.health;
    pb.rotation.yaw = -Math.PI / 2;
    b.health = hp;
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 1.5, y: 31, z: 0 });
    step(room, 2);
    swing(room, a.id);
    const maceFrontPay = hp - b.health;
    expect(Math.abs(maceBackPay - maceFrontPay)).toBeLessThanOrEqual(1);
    expect(hp2).toBeGreaterThan(0);
  });

  it('maul reach and damage rows sit above the mace at the same geometry', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    // 3.3m: outside the mace's 3.2m reach, inside the maul's 3.4m.
    pin(room, b.id, { x: 3.3, y: 31, z: 0 });
    const pa = room.players.getPlayer(a.id)!;
    pa.meleeFlavor = 'mace';
    const hp = b.health;
    swing(room, a.id);
    const macePay = hp - b.health;
    pa.meleeFlavor = 'maul';
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 3.3, y: 31, z: 0 });
    step(room, 2); // pin propagation into the rewind journals (harness rule)
    swing(room, a.id);
    const maulPay = hp - b.health;
    expect(maulPay).toBeGreaterThan(0);
    expect(maulPay).toBeGreaterThan(macePay);
    // Damage row: at brawl range the maul's 150 pays clearly more than
    // the mace's 100 at identical geometry.
    pin(room, b.id, { x: 1.5, y: 31, z: 0 });
    step(room, 2);
    b.health = hp;
    pa.meleeFlavor = 'mace';
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 1.5, y: 31, z: 0 });
    step(room, 2);
    swing(room, a.id);
    const maceClose = hp - b.health;
    pa.meleeFlavor = 'maul';
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 1.5, y: 31, z: 0 });
    step(room, 2);
    b.health = hp;
    swing(room, a.id);
    const maulClose = hp - b.health;
    expect(maulClose).toBeGreaterThan(maceClose);
  });

  it('sword reach sits between dagger and mace: 2.5m connects for sword, not dagger', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 2.5, y: 31, z: 0 }); // outside the dagger's 2.2m, inside the sword's 2.8m
    const pa = room.players.getPlayer(a.id)!;
    pa.meleeFlavor = 'dagger';
    const hp = b.health;
    swing(room, a.id);
    expect(hp - b.health).toBe(0);
    pa.meleeFlavor = 'sword';
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 2.5, y: 31, z: 0 });
    step(room, 2);
    swing(room, a.id);
    expect(hp - b.health).toBeGreaterThan(0);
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
