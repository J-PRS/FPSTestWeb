import { describe, it, expect } from 'bun:test';
import { mkRoom, pin, twoPlayers, watch } from './harness.ts';
import { STATUS } from '../../../shared/status.ts';
import { simNowAdvance } from '../../src/simClock.ts';

// Melee rides the intent path: shotFired carries only aim, the server
// derives the arc point from the rewound origin - no position is
// claimed, so none can be forged.
describe('scenario: melee intent', () => {
  it('a shotFired swing damages a target inside the arc', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 2, y: 31, z: 0 });
    const w = watch(room);
    const hp = b.health;
    room.messages.handleMessage(a.id, {
      type: 'shotFired', weaponType: 10 /* Melee */, dir: { x: 1, y: 0, z: 0 },
    } as never);
    expect(b.health).toBeLessThan(hp);
    expect(w.count('playerHit')).toBeGreaterThan(0);
  });

  it('aiming away from the target whiffs - no damage', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: -2, y: 31, z: 0 });
    const hp = b.health;
    room.messages.handleMessage(a.id, {
      type: 'shotFired', weaponType: 10 /* Melee */, dir: { x: 1, y: 0, z: 0 },
    } as never);
    expect(b.health).toBeGreaterThanOrEqual(hp);
  });

  it('WYSIWYG: a victim inside the cone at hug range pays even off-axis', () => {
    // Regression for the 2026-12-15 facehug miss class: the old blast
    // anchored 2.24m ahead of the swinger, so victims hugging beside the
    // fist's forward point passed the client cone but fell outside the
    // server sphere (15/15 env-gate refusals in one match). The blast is
    // now origin-centered: any victim inside the client cone is inside
    // the server envelope by construction.
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    // 40 degrees off the aim axis at 2m - well inside the cone
    // (MELEE_ARC_DOT 0.55 ~= 57 deg), the geometry facehug brawls produce.
    pin(room, b.id, { x: 2 * Math.cos(Math.PI * 40 / 180), y: 31, z: 2 * Math.sin(Math.PI * 40 / 180) });
    const hp = b.health;
    room.messages.handleMessage(a.id, {
      type: 'shotFired', weaponType: 10 /* Melee */, dir: { x: 1, y: 0, z: 0 },
    } as never);
    expect(b.health).toBeLessThan(hp);
  });

  it('a victim beside the swinger outside the cone whiffs - no phantom', () => {
    // Victim-side WYSIWYG: 90 degrees off-axis at hug range is inside the
    // raw sphere, but the cone gate must refuse it - nobody saw a punch
    // land sideways, so nobody takes damage sideways.
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 0, y: 31, z: 1.5 });
    const hp = b.health;
    room.messages.handleMessage(a.id, {
      type: 'shotFired', weaponType: 10 /* Melee */, dir: { x: 1, y: 0, z: 0 },
    } as never);
    expect(b.health).toBeGreaterThanOrEqual(hp);
  });

  it('a target beyond fist reach whiffs - no damage', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 8, y: 31, z: 0 });
    const hp = b.health;
    room.messages.handleMessage(a.id, {
      type: 'shotFired', weaponType: 10 /* Melee */, dir: { x: 1, y: 0, z: 0 },
    } as never);
    expect(b.health).toBeGreaterThanOrEqual(hp);
  });

  it('a resent swing with the same shotId adjudicates once', () => {
    const room = mkRoom({ bots: 2 });
    const [a, b] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    pin(room, b.id, { x: 2, y: 31, z: 0 });
    const w = watch(room);
    const hp = b.health;
    const swing = (): never => ({ type: 'shotFired', weaponType: 10 /* Melee */, dir: { x: 1, y: 0, z: 0 }, shotId: 'sw1' } as never);
    // The client ledger resends dropped fire claims - a deduped replay
    // must not pay the swing twice.
    room.messages.handleMessage(a.id, swing());
    room.messages.handleMessage(a.id, swing());
    room.messages.handleMessage(a.id, swing());
    expect(b.health).toBeLessThan(hp);
    expect(w.count('playerHit')).toBe(1);
  });

  it('a swing decloaks for a flash - revealed through 400ms, hidden again by 1.1s', () => {
    // The intent-path fire hole: melee swings used to skip the 'fire'
    // emit entirely, so cloaked melee never opened the reveal window.
    // Melee pays a flash (MELEE_REVEAL_S 0.5s), not the 2s a gun pays:
    // the server backdates lastFireSim, so shootRevealed closes early
    // against the same full-window predicate every consumer shares.
    const room = mkRoom({ bots: 2 });
    const [a] = twoPlayers(room);
    pin(room, a.id, { x: 0, y: 31, z: 0 });
    a.status = STATUS.CLOAK;
    expect(room.cloakHiddenOf(a.id)).toBe(true);
    room.messages.handleMessage(a.id, {
      type: 'shotFired', weaponType: 10 /* Melee */, dir: { x: 1, y: 0, z: 0 },
    } as never);
    expect(room.cloakHiddenOf(a.id)).toBe(false); // the swing reveals
    simNowAdvance(400);
    expect(room.cloakHiddenOf(a.id)).toBe(false); // still inside the flash
    simNowAdvance(700); // 1.1s total - past the flash, inside a gun's 2s
    expect(room.cloakHiddenOf(a.id)).toBe(true);
  });
});
