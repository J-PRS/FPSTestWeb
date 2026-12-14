/* oxlint-disable typescript/no-explicit-any -- test stubs are deliberately loosely typed */
// Park starvation: roster churn re-parking a scatter drop must NOT reset
// the grace deadline. Live evidence: a rolling drop (v1.87) re-parked by
// resync roster replays landing inside the grace window never materialized
// - the persistent null-pos pickup desync. The first park's deadline stands.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import type { ServerMessage } from '../../../shared/protocol.js';
import { makeDeps, feed } from './netHarness.js';

vi.mock('../core/sfx.js', () => ({ at: (): void => { return; }, shotAt: (): void => { return; }, init: (): void => { return; }, hitMarker: (): void => { return; }, playerHurt: (): void => { return; }, shieldHit: (): void => { return; }, killConfirm: (): void => { return; }, flagCue: (): void => { return; }, matchHorn: (): void => { return; } }));
vi.mock('../core/sfx/player.js', () => ({ powerup: (): void => { return; } }));
vi.mock('../entities/PlayerModel.js', (): { PlayerModel: () => { load: () => Promise<void>; } } => ({
  PlayerModel: function (): { load: () => Promise<void>; } {
    return new Proxy({ load: (): Promise<void> => Promise.resolve() }, {
      get: (t, k): unknown => (k in t ? (t as Record<PropertyKey, unknown>)[k] : (): void => { return; }),
    });
  },
}));
vi.mock('../effects/glowTexture.js', () => ({
  getGlowTexture: (): THREE.Texture => new THREE.Texture(),
  getPuffTexture: (): THREE.Texture => new THREE.Texture(),
}));
globalThis.fetch = ((): Promise<Response> => new Promise<Response>((): void => { return; })) as unknown as typeof fetch;

describe('pickup park churn starvation', (): void => {
  let h!: ReturnType<typeof makeDeps>;
  beforeEach((): void => {
    vi.useFakeTimers();
    h = makeDeps();
  });
  afterEach((): void => { vi.useRealTimers(); });

  const pickups = (): Map<number, any> => h.world.netPickups as unknown as Map<number, any>;

  const rollingSpawn = (id: number): ServerMessage => ({
    type: 'pickupSpawn', id, pos: { x: 12, y: 1, z: 10 }, kind: 'gem', val: 1, vel: { x: 1.8, y: 0, z: 0.5 },
  }) as ServerMessage;

  it('re-park inside the grace window keeps the ORIGINAL deadline', (): void => {
    feed(h.nm, rollingSpawn(31));
    expect(pickups().has(31)).toBe(false); // parked, no corpse yet
    // Roster churn re-parks the same drop 700ms into the 800ms grace.
    vi.advanceTimersByTime(700);
    feed(h.nm, rollingSpawn(31));
    expect(pickups().has(31)).toBe(false);
    // 150ms later the ORIGINAL 800ms deadline fires - a reset deadline
    // (the starvation bug) would still be 650ms out.
    vi.advanceTimersByTime(150);
    expect(pickups().has(31)).toBe(true);
  });

  it('repeated churn can never starve the drop past the first deadline', (): void => {
    feed(h.nm, rollingSpawn(32));
    for (let i = 0; i < 20; i += 1) {
      vi.advanceTimersByTime(100);
      if (pickups().has(32)) {break;}
      feed(h.nm, rollingSpawn(32));
    }
    vi.advanceTimersByTime(200);
    expect(pickups().has(32)).toBe(true);
  });
});
