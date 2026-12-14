// Rebase-drain gib suppression: kills replaying through the wake backlog
// are minutes-stale history the seat supersedes - their debris must never
// spawn (it litters the re-seated world), while the corpse truth (hide,
// deathGibbed latch) still applies. Once truth seats, gibs spawn again.
import { describe, it, expect, afterEach } from 'vitest';
import * as THREE from 'three';
import { gibBurst, type GibBodyDeps } from '../game/net/playerKill.js';
import { markRebaseUnseated, markTruthSeated } from '../game/net/resync.js';
import type { Terrain } from '../world/terrain.js';

const flatTerrain = { getHeight: (): number => -100, getHeightVisual: (): number => -100 } as unknown as Terrain;

function makeDeps() {
  const scene = new THREE.Scene();
  const world = { playerDebrisList: [] as unknown[] };
  const deps: GibBodyDeps = {
    world: world as never,
    lazyScene: () => scene,
    lazyTerrain: () => flatTerrain,
    lazyPlayer: () => ({ pos: new THREE.Vector3() }),
    lazyHud: () => ({ removePlayerIndicator: (): void => {} }),
    lazyHealthBarSystem: () => ({ removeBar: (): void => {} }),
    logger: { warn: (): void => {}, info: (): void => {} } as never,
  };
  return { deps, world };
}

function makeCorpse() {
  const state = { hidden: false };
  const corpse = {
    deathGibbed: false,
    playerId: 'bot-x',
    position: new THREE.Vector3(0, 1, 0),
    vel: new THREE.Vector3(),
    team: undefined,
    hide: (): void => { state.hidden = true; },
    model: { deathParts: (): null => null },
  };
  return { corpse, state };
}

afterEach(() => {
  // Never leak module seat state into other tests.
  markTruthSeated();
});

describe('gib suppression during rebase drain', () => {

  it('unseated: no debris spawns, but the corpse still hides and latches', () => {
    markRebaseUnseated();
    const { deps, world } = makeDeps();
    const { corpse, state } = makeCorpse();
    gibBurst(deps, corpse as never, undefined, undefined, 0.5);
    expect(world.playerDebrisList.length).toBe(0);
    expect(state.hidden).toBe(true);
    expect(corpse.deathGibbed).toBe(true);
  });

  it('seated: debris spawns again after truth lands', () => {
    markRebaseUnseated();
    markTruthSeated();
    const { deps, world } = makeDeps();
    const { corpse } = makeCorpse();
    gibBurst(deps, corpse as never, undefined, undefined, 0.5);
    expect(world.playerDebrisList.length).toBe(1);
    // leave no live debris behind for other suites
    for (const d of world.playerDebrisList as { update(n: number): void; dead: boolean; dispose(): void }[]) {
      for (let i = 0; i < 4000 && !d.dead; i += 1) {d.update(0.05);}
      d.dispose();
    }
  });

  it('normal play (never unseated): debris spawns', () => {
    const { deps, world } = makeDeps();
    const { corpse } = makeCorpse();
    gibBurst(deps, corpse as never, undefined, undefined, 0.5);
    expect(world.playerDebrisList.length).toBe(1);
    for (const d of world.playerDebrisList as { update(n: number): void; dead: boolean; dispose(): void }[]) {
      for (let i = 0; i < 4000 && !d.dead; i += 1) {d.update(0.05);}
      d.dispose();
    }
  });
});
