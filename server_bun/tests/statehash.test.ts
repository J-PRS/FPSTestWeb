import { describe, test, expect } from 'bun:test';
import { computeStateHash, computeWireStateHash, computeLegacyWireStateHash } from '../../shared/stateHash.ts';

// The desync check only works if server and client hash identically - 
// this pins the algorithm itself so neither end can silently drift
// (which is exactly what the old djb2/FNV split did: 0% match rate).
describe('computeStateHash', () => {
  const players: [string, { x: number; y: number; z: number; health: number; isDead: boolean }][] = [
    ['alpha', { x: 1.4, y: 2.5, z: -3.6, health: 87, isDead: false }],
    ['bravo', { x: -10.1, y: 0, z: 7.9, health: 0, isDead: true }],
  ];

  test('is order-insensitive (reconnects reorder the roster)', () => {
    const forward = computeStateHash(players);
    const backward = computeStateHash(players.toReversed());
    expect(forward).toBe(backward);
  });

  test('wire validation ignores causally recipient-dependent positions and health echoes', () => {
    const a = computeWireStateHash([['p', { x: 1.2, y: 0, z: 0, health: 50, isDead: false }]]);
    const b = computeWireStateHash([['p', { x: 99.4, y: 20, z: -30, health: 50, isDead: false }]]);
    expect(a).toBe(b);
    expect(computeWireStateHash([['p', { x: 1.2, y: 0, z: 0, health: 50, isDead: false }]])).toBe(computeWireStateHash([['p', { x: 1.2, y: 0, z: 0, health: 80, isDead: false }]]));
    expect(computeLegacyWireStateHash([['p', { x: 1.2, y: 0, z: 0, health: 50, isDead: false }]])).not.toBe(computeLegacyWireStateHash([['p', { x: 1.2, y: 0, z: 0, health: 80, isDead: false }]]));
    expect(computeStateHash([['p', { x: 1.2, y: 0, z: 0, health: 50, isDead: false }]])).not.toBe(computeStateHash([['p', { x: 99.4, y: 20, z: -30, health: 50, isDead: false }]]));
  });

  test('echo-channel lag cannot trip the hash', () => {
    // Health is server-owned and echoed at ~2Hz - the client's value is
    // always up to one interval stale while a heal channel runs. The
    // contract: lag inside a bucket is invisible, a dropped hit is not.
    const base: [string, { x: number; y: number; z: number; health: number; isDead: boolean }][] =
      [['p', { x: 0, y: 0, z: 0, health: 50, isDead: false }]];
    const h = computeStateHash(base);
    // ±1hp of heal-echo lag - the same 4hp bucket as 50 (48..51).
    for (const lagged of [48, 49, 51]) {
      expect(computeStateHash([['p', { x: 0, y: 0, z: 0, health: lagged, isDead: false }]])).toBe(h);
    }
    // A real hit (>=4hp swing) crosses a bucket and MUST differ.
    expect(computeStateHash([['p', { x: 0, y: 0, z: 0, health: 45, isDead: false }]])).not.toBe(h);
  });

  test('server hash scope excludes grace seats like the tick fanout does', async () => {
    const { TickLoop } = await import('../src/TickLoop.ts');
    const rows = new Map([
      ['live', { position: { x: 1, y: 2, z: 3 }, health: 50, isDead: false, status: 0, hasReceivedPosition: true }],
      ['unreported', { position: { x: 5, y: 5, z: 5 }, health: 50, isDead: false, status: 0, hasReceivedPosition: false }],
      ['graced', { position: { x: 9, y: 9, z: 9 }, health: 50, isDead: false, status: 0, hasReceivedPosition: true }],
    ]);
    const room = {
      players: { getAllPlayers: () => rows },
      sessions: { state: (id: string) => ({ live: 'active', graced: 'grace' } as Record<string, string>)[id] },
      moveSim: { energyOf: () => 1 },
    };
    const fn = (TickLoop.prototype as unknown as { stateHashRows(room: unknown, includeGrace?: boolean): Map<string, { x: number; y: number; z: number; health: number; isDead: boolean }> }).stateHashRows;
    expect(computeWireStateHash(fn.call(TickLoop.prototype, room))).toBe(computeWireStateHash([['live', { x: 1, y: 2, z: 3, health: 50, isDead: false }]]));
    expect(computeWireStateHash(fn.call(TickLoop.prototype, room, true))).toBe(computeWireStateHash([
      ['live', { x: 1, y: 2, z: 3, health: 50, isDead: false }],
      ['graced', { x: 9, y: 9, z: 9, health: 50, isDead: false }],
    ]));
  });

  test('distinguishes state changes it claims to watch', () => {
    const base: [string, { x: number; y: number; z: number; health: number; isDead: boolean }][] =
      [['p', { x: 0, y: 0, z: 0, health: 50, isDead: false }]];
    const h = computeStateHash(base);
    expect(computeStateHash([['p', { x: 1, y: 0, z: 0, health: 50, isDead: false }]])).not.toBe(h);
    expect(computeWireStateHash([['p', { x: 1, y: 0, z: 0, health: 50, isDead: false }]])).toBe(computeWireStateHash(base));
    // Health stays in the deterministic replay hash but is outside the
    // causally comparable wire hash.
    expect(computeStateHash([['p', { x: 0, y: 0, z: 0, health: 45, isDead: false }]])).not.toBe(h);
    expect(computeWireStateHash([['p', { x: 0, y: 0, z: 0, health: 45, isDead: false }]])).toBe(computeWireStateHash(base));
    expect(computeStateHash([['p', { x: 0, y: 0, z: 0, health: 50, isDead: true }]])).not.toBe(h);
    expect(computeStateHash([['q', { x: 0, y: 0, z: 0, health: 50, isDead: false }]])).not.toBe(h);
    expect(computeStateHash([])).not.toBe(h); // membership counts
  });
});

// Room seeds: production rooms carry a minted private stream so a
// recorded match can replay its draw sequence; seedless rooms keep the
// injectable botRand default (harness compat).
describe('room rng seeding', () => {
  test('same seed reproduces the same draw stream; seedless stays ambient', async () => {
    const { Room } = await import('../src/Room.ts');
    const a = new Room('a', null, '', undefined, { moveAuthority: false, seed: 4242 });
    const b = new Room('b', null, '', undefined, { moveAuthority: false, seed: 4242 });
    // Ctor-time consumers (spawn scatter) draw off the stream - compare
    // the two seeded rooms to each other so that consumption is aligned.
    expect(a.rngStream?.draws).toBe(b.rngStream?.draws);
    for (let i = 0; i < 50; i += 1) { expect(a.rng()).toBe(b.rng()); }
    // Unseeded room keeps the injectable default (botRand).
    const c = new Room('c', null, '', undefined, { moveAuthority: false });
    expect(c.rngSeed).toBeUndefined();
    a.dispose(); b.dispose(); c.dispose();
  });
});
