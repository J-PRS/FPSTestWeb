import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

import { CHAINGUN_CONFIG } from '../projectiles/chaingunConfig.js';
import { ProjCollide, type CollideHost } from '../projectiles/projCollide.js';
import type { Targetable } from '../entities/balls.js';
import type { Terrain } from '../world/terrain.js';
import type { ProjectileConfig } from '../projectiles/types.js';

vi.mock('../game/ghostClaim.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../game/ghostClaim.js')>();
  return { ...actual, noteGhostClaim: vi.fn() };
});
import { noteGhostClaim } from '../game/ghostClaim.js';

const lowTerrain = { getHeight: (): number => -1000 } as unknown as Terrain;

function host(from: [number, number, number], to: [number, number, number], config: ProjectileConfig): CollideHost {
  const hitPoint = new THREE.Vector3();
  return {
    pos: new THREE.Vector3(...to),
    prevPos: new THREE.Vector3(...from),
    vel: new THREE.Vector3(1, 0, 0),
    age: 0,
    lastDt: 0.05,
    config,
    shotOrigin: new THREE.Vector3(...from),
    shotId: 'shotA',
    pullShotId: 'shotA',
    hitPoint,
    hitPointValid: false,
    hitX: 0, hitY: 0, hitZ: 0, hitT: 0,
    minHitDist: 0,
    hitAccuracy: 0,
    hitAge: 0,
    hitDistance: 0,
    hitBall: null,
    hitPlayerId: null,
    hitBolt: null,
    worldContact: false,
    bouncesTaken: 0,
    armed: true,
    bodiesLive: true,
    canBounce: false,
    hitRadius: config.bodyRadius,
    directHit: false,
    wakeBallDistances: new Map<Targetable, number>(),
    wakePlayerDistances: new Map<string, number>(),
    sweepLocal: null,
    shooterTeam: null,
    localClass: null,
    solids: (): [] => [],
    solidIdx: (): null => null,
    dynSolids: (): [] => [],
    hitAt(x: number, y: number, z: number, t: number): void { hitPoint.set(x, y, z); this.hitPointValid = true; this.hitX = x; this.hitY = y; this.hitZ = z; this.hitT = t; },
    stickAt: (): void => undefined,
    clampFuse: (): void => undefined,
    explode: (): void => undefined,
    pierced: new Set<string | number>(),
    pierceQueue: [],
  };
}

describe('painted ghost report coordinates', (): void => {
  it('reports the victim in networked eye-height coordinates', (): void => {
    vi.mocked(noteGhostClaim).mockClear();
    const h = host([-2, 1.25, 0], [2, 1.25, 0], CHAINGUN_CONFIG);
    const eye = new THREE.Vector3(0, 2, 0);
    new ProjCollide(h).checkCollisions(lowTerrain, undefined, new Map([['vic', eye]]), undefined, new Map([['vic', 'medium']]));
    expect(noteGhostClaim).toHaveBeenCalledWith('vic', 0, 2, 0, true, 'shotA');
  });
});
