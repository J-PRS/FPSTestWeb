/* oxlint-disable typescript/no-explicit-any -- test stubs are deliberately loosely typed */
/** Victim-side hit edges through the real dispatch: the lethal-echo
 *  zombie guard (a playerHit with health<=0 must NOT revive a predicted-
 *  dead seat - the kill wire owns the death) and the alive-proof revive
 *  (server says we live, un-die to its health). */
import { describe, it, expect, vi } from 'vitest';
import { makeDeps, feed } from './netHarness.js';
import type { ServerMessage } from '../../../shared/protocol.js';

vi.mock('../game/sfx.js', () => ({ sfx: new Proxy({}, { get: (): () => void => (): void => { return; } }) }));
vi.mock('../player/PlayerModel.js', () => ({ PlayerModel: class { readonly stub = true; } }));

function hitMsg(health: number): ServerMessage {
  return {
    type: 'playerHit', shooterId: 'BOT-X', targetId: 'tester-local',
    damage: 35, health, armor: 0,
  } as unknown as ServerMessage;
}

describe('victim-side hit edges (wire level)', (): void => {
  it('a non-lethal hit on a predicted-dead seat revives to server health', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; health: number };
    player.isDead = true;
    player.health = 0;
    feed(h.nm, hitMsg(40));
    expect(player.isDead).toBe(false);
    expect(player.health).toBe(40);
  });

  it('a lethal-edge hit does NOT revive - the kill wire owns the death', (): void => {
    const h = makeDeps();
    const player = h.player as { isDead: boolean; health: number };
    player.isDead = true;
    player.health = 0;
    feed(h.nm, hitMsg(0));
    // The zombie guard: reviving into a 0hp body would un-brick the seat
    // one tick before the kill wire re-kills it - a visible corpse flash.
    expect(player.isDead).toBe(true);
  });

  it('a hit on a wire-confirmed corpse never revives', (): void => {
    const h = makeDeps();
    const player = h.player as unknown as { isDead: boolean; health: number; deadConfirmedByWire: boolean };
    player.isDead = true;
    player.health = 0;
    player.deadConfirmedByWire = true;
    feed(h.nm, hitMsg(40));
    expect(player.isDead).toBe(true);
  });
});
