/* oxlint-disable typescript/no-explicit-any -- test stubs are deliberately loosely typed */
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { Projectile } from '../projectiles/Projectile.js';
import { HOOK_CONFIG } from '../projectiles/beltConfigs.js';
import { handleProjectileImpact } from '../game/combat/impact.js';

vi.mock('../effects/glowTexture.js', () => ({
  getGlowTexture: (): THREE.Texture => new THREE.Texture(),
  getPuffTexture: (): THREE.Texture => new THREE.Texture(),
}));

/** Sky whiff, full client pipeline: fly a real hook dart past its 0.45s
 *  fuse over flat low terrain (never touched), then run the real impact
 *  path the update loop runs for every exploded shell. ANY applyPull is
 *  the whiff-reel bug. */
describe('hook whiff - client prediction', (): void => {
  it('a fuse-expiry pop in empty air never pulls the thrower', (): void => {
    const scene = new THREE.Scene();
    const origin = new THREE.Vector3(0, 32, 0);
    const dir = new THREE.Vector3(0.5, 0.866, 0); // up into open sky
    const p = new Projectile(scene, origin, dir, new THREE.Vector3(), HOOK_CONFIG);

    const terrain = { getHeight: (): number => -100 } as never;
    const dt = 1 / 60;
    let explodedAt = -1;
    for (let f = 0; f < 120 && !p.dead; f += 1) {
      p.update(dt, terrain, [], new Map(), [], new Map());
      if (p.exploded && explodedAt < 0) {explodedAt = p.age;}
    }
    expect(explodedAt).toBeGreaterThan(0);
    expect(p.hitPlayerId).toBeFalsy();
    expect(p.hitPointValid).toBe(false);

    const player = {
      pos: new THREE.Vector3(0, 32, 0),
      mods: { knockbackTaken: 1 },
      applyPull: vi.fn(),
      applyKnockback: vi.fn(),
    };
    const c = {
      deps: {
        lazyPlayer: () => player,
        lazyScene: () => scene,
        lazyEffects: () => new Proxy({}, { get: () => vi.fn() }),
        lazyTerrain: () => terrain,
        lazyCamera: () => null,
        lazyDemoManager: () => null,
        lazyNetworkManager: () => ({ getLocalPlayerId: () => 'me', isConnected: () => false, authorityShells: () => false }),
        world: {
          explosions: [], implosions: [], scorches: [], aoeGizmos: [], debrisList: [],
          remotePlayers: new Map(), selfBlastStamps: [], instagib: false, igun: false,
          projectileRegistry: { byShotId: new Map(), byId: new Map(), byFanSlot: new Map() },
        },
        explosionTracker: { addExplosion: vi.fn() },
      },
      applyExplosionForce: vi.fn(),
      predictLocalShove: vi.fn(() => false),
      applyForceToPrey: vi.fn(),
      processExplosion: vi.fn(),
    } as never;
    handleProjectileImpact(c, p);
    expect(player.applyPull, 'whiff pulled the thrower').not.toHaveBeenCalled();
    p.dispose();
  });
});
