import { describe, it, expect } from 'bun:test';
import { HitLedger, type LedgerHost } from '../src/hitLedger.ts';
import { PlayerManager } from '../src/PlayerManager.ts';
import type { ServerMessage } from '../../shared/protocol.ts';

/** The killing blow must echo playerHit like any other hit - the
 *  shooter's damage number + hitmarker live on that echo client-side
 *  (authority-simmed shells paint nothing predicted), and before this
 *  lane kill shots showed nothing. Pin: the hit edge exists AND lands
 *  before the kill wire so hit-then-kill ordering holds everywhere. */

function host() {
  const players = new PlayerManager();
  players.addPlayer('victim');
  players.addPlayer('shooter');
  const broadcast: ServerMessage[] = [];
  const c = {
    broadcast: (m: ServerMessage): void => { broadcast.push(m); },
    playerManager: players,
    chargeBank: { of: (): number => 0, discharge: (): void => undefined, corpse: (): void => undefined },
    killFeed: { announce: (): void => undefined },
    respawner: { schedule: (): void => undefined },
    hb: (): void => undefined,
    deps: {},
  } as unknown as LedgerHost;
  return { c, broadcast };
}

describe('hit ledger - lethal hit edge', () => {
  it('a killing blow emits playerHit BEFORE playerKill', () => {
    const { c, broadcast } = host();
    const ledger = new HitLedger();
    ledger.applyHit(c, 'shooter', 'victim', 125,
      { killed: true, newHealth: 0, newArmor: 0 },
      { label: 'aoe', weapon: 0 });
    const types = broadcast.map((m) => m.type);
    const hitAt = types.indexOf('playerHit');
    const killAt = types.indexOf('playerKill');
    expect(hitAt).toBeGreaterThanOrEqual(0);
    expect(killAt).toBeGreaterThanOrEqual(0);
    expect(hitAt).toBeLessThan(killAt);
    const hit = broadcast[hitAt] as { damage?: number; health?: number };
    expect(hit.damage).toBe(125);
    expect(hit.health).toBe(0);
  });

  it('non-lethal hits still emit exactly one edge (no double-paint)', () => {
    const { c, broadcast } = host();
    const ledger = new HitLedger();
    ledger.applyHit(c, 'shooter', 'victim', 25,
      { killed: false, newHealth: 100, newArmor: 0 },
      { label: 'aoe', weapon: 0 });
    expect(broadcast.filter((m) => m.type === 'playerHit')).toHaveLength(1);
  });
});
