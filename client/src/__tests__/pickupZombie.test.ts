// Regression: a scatter drop parks its spawn waiting for the corpse frame;
// a roster row for the same id carries no vel and spawns immediately. The
// parked timer then fired a SECOND spawnNugget that overwrote the wire map
// entry - orphaning the first nugget into a serverOwned NOWIRE zombie:
// resting on the floor forever, collect-proof (server doesn't know it),
// reap-proof (reconcile never saw it). The chokepoint now consumes the
// park entry and retires any occupant inside spawnNugget itself.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeDeps, feed } from './netHarness.js';

vi.mock('../core/sfx.js', () => ({ at: (): void => { return; }, shotAt: (): void => { return; }, init: (): void => { return; }, hitMarker: (): void => { return; }, playerHurt: (): void => { return; }, shieldHit: (): void => { return; }, killConfirm: (): void => { return; }, flagCue: (): void => { return; }, matchHorn: (): void => { return; } }));
vi.mock('../entities/PlayerModel.js', (): { PlayerModel: () => { load: () => Promise<void> } } => ({
  PlayerModel: function (): { load: () => Promise<void> } {
    return new Proxy({ load: (): Promise<void> => Promise.resolve() }, {
      get: (t, k): unknown => (k in t ? (t as Record<PropertyKey, unknown>)[k] : (): void => { return; }),
    });
  },
}));
vi.mock('../core/sfx/player.js', () => ({ powerup: (): void => { return; } }));
globalThis.fetch = ((): Promise<Response> => new Promise<Response>((): void => { return; })) as unknown as typeof fetch;

describe('pickup zombie regression', (): void => {
  // oxlint-disable-next-line init-declarations -- assigned in beforeEach
  let h!: ReturnType<typeof makeDeps>;
  beforeEach((): void => { h = makeDeps(); vi.useFakeTimers(); });
  afterEach((): void => { vi.useRealTimers(); });

  it('park-then-roster spawns exactly one nugget for the id', (): void => {
    const pos = { x: 50, y: 10, z: 50 };
    // Scatter edge with vel and no fresh corpse nearby - parks the drop.
    feed(h.nm, { type: 'pickupSpawn', id: 5, pos, kind: 'gem', val: 1, vel: { x: 1, y: 2, z: 1 } } as never);
    const ents = h.nuggets;
    expect(ents.length).toBe(0); // still parked
    // Roster row without vel - the join/resync shape - spawns immediately.
    feed(h.nm, { type: 'pickupRoster', rows: [{ id: 5, pos, kind: 'gem', val: 1 }] } as never);
    expect(ents.length).toBe(1);
    // The parked timer must not fire a second spawn.
    vi.advanceTimersByTime(1000);
    expect(ents.length).toBe(1);
    // And the wire entry must reference the surviving nugget (no orphan).
    const wire = [...(h.world.netPickups as unknown as Map<number, { nugget: object }>).values()];
    expect(wire.length).toBe(1);
    expect(wire[0]!.nugget).toBe(ents[0]);
  });

  it('roster rest rows reseat a live replica exactly', (): void => {
    feed(h.nm, { type: 'pickupSpawn', id: 6, pos: { x: 1, y: 2, z: 3 }, kind: 'gem', val: 1 } as never);
    const wire = h.world.netPickups as unknown as Map<number, { nugget: { pos: { x: number; y: number; z: number }; atRest: boolean } }>;
    feed(h.nm, { type: 'pickupRoster', rows: [{ id: 6, pos: { x: 4, y: 5, z: 6 }, kind: 'gem', val: 1 }] } as never);
    const n = wire.get(6)!.nugget;
    expect(n.pos).toEqual({ x: 4, y: 5, z: 6 });
    expect(n.atRest).toBe(true);
  });
});
