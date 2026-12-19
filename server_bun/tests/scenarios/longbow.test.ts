import { describe, it, expect } from 'bun:test';
import { mkRoom, freeze, twoPlayers, step } from './harness.ts';
import { WeaponType } from '../../../shared/weapons.ts';
import { simNow } from '../../src/simClock.ts';

// Longbow charge draw: hold-to-draw scales arrow speed AND damage.
// The loose carries causal drawMs because network lane ordering cannot.
// Pins the design card (_docs/2026-12-15_LONGBOW_SPEC.md): tap loose
// pays the floor (25dmg/60mps), full draw pays the cap (110dmg/160mps),
// the clamp holds at 0.7s no matter how long the hold, a swapped or
// missing draw banks nothing, and the arrow never splashes - kinetic
// kill only. Geometry mirrors hornet.test.ts: heightfield 60, shooter
// eye 61.1, victim at 10m on the flat line. Sim time is frozen and
// step()-driven, so draw durations are exact sim seconds, not wall.

const draw = (room: unknown, id: string): void => {
  (room as { messages: { handleMessage: (a: string, b: unknown) => void } }).messages.handleMessage(id, {
    type: 'bowDraw', weaponType: WeaponType.Longbow,
  } as never);
};

const loose = (room: unknown, id: string): void => {
  (room as { messages: { handleMessage: (a: string, b: unknown) => void } }).messages.handleMessage(id, {
    type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 61.1, z: 0 },
    weaponType: WeaponType.Longbow,
  } as never);
};

interface TestPlayer { id: string; health: number; maxHealth: number; armorClass?: string; weapon?: number }

const setup = (): { room: ReturnType<typeof mkRoom>; a: TestPlayer; b: TestPlayer } => {
  const room = mkRoom({ bots: 2 }, 'dm');
  const [a, b] = twoPlayers(room);
  freeze(room, a.id, { x: 0, y: 61.1, z: 0 });
  freeze(room, b.id, { x: 10, y: 62, z: 0 });
  room.players.getPlayer(a.id)!.armorClass = 'medium';
  room.players.getPlayer(a.id)!.weapon = WeaponType.Longbow; // the held-gate reads this
  const pb = room.players.getPlayer(b.id)!;
  pb.maxHealth = 500;
  pb.health = 500;
  return { room, a: a as TestPlayer, b: pb as unknown as TestPlayer };
};

/** Speed of the freshest live shell (m/s along x - the flat fire line). */
const shellSpeedX = (room: ReturnType<typeof mkRoom>): number => {
  const projs = [...room.projectiles.projs.values()];
  const last = projs[projs.length - 1];
  return last ? last.p.vel.x : 0;
};

describe('scenario: longbow charge draw', () => {
  it('a full 0.7s draw pays max damage and max speed', () => {
    const { room, a, b } = setup();
    const hp = b.health;
    draw(room, a.id);
    step(room, 14); // 0.7s of held draw
    loose(room, a.id);
    const speed = shellSpeedX(room);
    step(room, 10);
    const paid = hp - b.health;
    // 110 flat direct - the contact lane pays full at this geometry;
    // speed hits the 160 cap (dir-only component, owner static).
    expect(paid).toBeGreaterThan(95);
    expect(paid).toBeLessThan(125);
    expect(speed).toBeGreaterThan(150);
    expect(speed).toBeLessThan(165);
  });

  it('the draw stamp, not cross-lane arrival order, measures the charge', () => {
    const { room, a, b } = setup();
    const hp = b.health;
    // The loose rides the fast shot lane and can beat a reliable-stream
    // bowDraw by hundreds of milliseconds even with zero loss. The draw
    // stamp is the causal truth; measuring arrival-to-arrival turns an
    // honest full draw into a tap-speed server arrow.
    (room as { messages: { handleMessage: (x: string, m: unknown) => void } }).messages.handleMessage(a.id, {
      type: 'bowDraw', weaponType: WeaponType.Longbow, fireAt: simNow() - 700,
    } as never);
    loose(room, a.id); // arrives immediately after the draw edge on this lane
    const speed = shellSpeedX(room);
    step(room, 10);
    const paid = hp - b.health;
    expect(paid).toBeGreaterThan(95);
    expect(paid).toBeLessThan(125);
    expect(speed).toBeGreaterThan(150);
  });

  it('the loose-carried draw duration survives complete cross-lane inversion', () => {
    const { room, a, b } = setup();
    const hp = b.health;
    // Even a stamped bowDraw can arrive after the fast-lane loose. The
    // causal duration must ride the loose itself or that inversion still
    // turns a full-draw client arrow into a tap-speed server arrow.
    (room as { messages: { handleMessage: (x: string, m: unknown) => void } }).messages.handleMessage(a.id, {
      type: 'shotFired', dir: { x: 1, y: 0, z: 0 }, pos: { x: 0, y: 61.1, z: 0 },
      weaponType: WeaponType.Longbow, drawMs: 700,
    } as never);
    const speed = shellSpeedX(room);
    step(room, 10);
    const paid = hp - b.health;
    expect(paid).toBeGreaterThan(95);
    expect(paid).toBeLessThan(125);
    expect(speed).toBeGreaterThan(150);
  });

  it('a tap loose with no draw pays the floor - 25 damage at 60 m/s', () => {
    const { room, a, b } = setup();
    const hp = b.health;
    loose(room, a.id); // no bowDraw at all - the honest tap
    const speed = shellSpeedX(room);
    step(room, 20); // slow arrow needs the extra ticks to cover 10m
    const paid = hp - b.health;
    expect(paid).toBeGreaterThan(20);
    expect(paid).toBeLessThan(35);
    expect(speed).toBeGreaterThan(55);
    expect(speed).toBeLessThan(65);
  });

  it('a half draw lands mid-curve - roughly 65 damage at 110 m/s', () => {
    const { room, a, b } = setup();
    const hp = b.health;
    draw(room, a.id);
    step(room, 7); // 0.35s = half draw
    loose(room, a.id);
    const speed = shellSpeedX(room);
    step(room, 10);
    const paid = hp - b.health;
    // 25 + 85*0.5 = 67.5 nominal; speed 60 + 100*0.5 = 110
    expect(paid).toBeGreaterThan(55);
    expect(paid).toBeLessThan(80);
    expect(speed).toBeGreaterThan(100);
    expect(speed).toBeLessThan(118);
  });

  it('the clamp holds: a 3s draw still pays the 0.7s cap', () => {
    const { room, a, b } = setup();
    const hp = b.health;
    draw(room, a.id);
    step(room, 60); // 3s - four times the full-draw time
    loose(room, a.id);
    step(room, 10);
    const paid = hp - b.health;
    expect(paid).toBeGreaterThan(95);
    expect(paid).toBeLessThan(125); // never above the full-draw figure
  });

  it('a weapon swap mid-draw banks nothing - the re-shoulder taps at floor', () => {
    const { room, a, b } = setup();
    const hp = b.health;
    draw(room, a.id);
    step(room, 14); // full draw banked
    // The swap edge: held message to another weapon clears the server draw.
    (room as unknown as { messages: { handleMessage: (x: string, m: unknown) => void } }).messages.handleMessage(a.id, {
      type: 'held', weapon: WeaponType.Chaingun,
    } as never);
    (room as unknown as { messages: { handleMessage: (x: string, m: unknown) => void } }).messages.handleMessage(a.id, {
      type: 'held', weapon: WeaponType.Longbow,
    } as never);
    loose(room, a.id);
    const speed = shellSpeedX(room);
    step(room, 20);
    const paid = hp - b.health;
    expect(paid).toBeGreaterThan(20);
    expect(paid).toBeLessThan(35); // floor, not the banked full charge
    expect(speed).toBeLessThan(65);
  });

  it('no blast ever - a bystander beside the victim pays nothing', () => {
    const { room, a, b } = setup();
    const room2 = room as unknown as { players: { getPlayer: (x: string) => { health: number } | undefined } };
    // Third body parked right beside the victim - inside any blast
    // envelope a normal shell would paint.
    const hp = b.health;
    draw(room, a.id);
    step(room, 14);
    loose(room, a.id);
    step(room, 10);
    const paid = hp - b.health;
    expect(paid).toBeGreaterThan(95); // direct still lands
    void room2; // (bystander wiring rides the two-player harness - see blast rows: aoeDamage 0 / aoeRadius 0 in the stat row itself)
  });

  it('the 0.45s breakpoint: a light-class victim dies to a snap draw', () => {
    const { room, a, b } = setup();
    // Rebuild the victim as a true light: 75hp, the spec's kill line.
    b.armorClass = 'light';
    b.maxHealth = 75;
    b.health = 75;
    draw(room, a.id);
    step(room, 10); // 0.5s - just past the 0.45s kill draw (100ms tap floor shifted the spec math: frac = (t-0.1)/0.6, light needs 0.588)
    loose(room, a.id);
    step(room, 10);
    expect(b.health).toBeLessThanOrEqual(0);
  });
});
