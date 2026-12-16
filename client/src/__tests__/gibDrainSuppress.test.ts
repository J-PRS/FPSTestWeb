// Rebase-drain gib suppression: kills replaying through the wake backlog
// are minutes-stale history the seat supersedes - their debris must never
// spawn (it litters the re-seated world), while the corpse truth (hide,
// deathGibbed latch) still applies. Once truth seats, gibs spawn again.
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { gibBurst, onPlayerKill, type GibBodyDeps } from '../game/net/playerKill.js';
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
  vi.useRealTimers();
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

  it('frame pressure skips the posed body-part bake but still drops a light burst', () => {
    vi.useFakeTimers();
    vi.setSystemTime(20_000);
    const { deps, world } = makeDeps();
    deps.lazyNetworkManager = () => ({ statsSource: () => ({ jsMs: 20 }) });
    const { corpse } = makeCorpse();
    let bakeCalls = 0;
    corpse.model.deathParts = (): null => { bakeCalls += 1; return null; };
    gibBurst(deps, corpse as never, undefined, undefined, 0.5);
    expect(bakeCalls).toBe(0);
    expect(world.playerDebrisList.length).toBe(1);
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

// The kill-wire cosmetic layer: feed rows are minutes-stale noise when
// they replay through the drain, but the truth half (roster dead flags,
// kill bookkeeping) must still apply in the same events.
function makeKillCtx() {
  const feedCalls: unknown[][] = [];
  const playerData = { isDead: false, health: 100 };
  const rosterRows = new Map([['victim-1', playerData]]);
  const world = {
    playbackMode: false,
    killCounts: new Map<string, number>(),
    deathCounts: new Map<string, number>(),
    remotePlayers: new Map(),
    killStreak: 0,
  };
  const ctx = {
    deps: {
      world,
      lazyHud: () => ({ feedKill: (...a: unknown[]): void => { feedCalls.push(a); } }),
      logger: { info: (): void => {}, warn: (): void => {} },
    },
    nm: () => ({
      getLocalPlayerId: () => 'me',
      getPlayers: () => rosterRows,
    }),
  };
  return { ctx: ctx as never, feedCalls, playerData, world };
}

describe('kill-wire cosmetics during rebase drain', () => {

  it('unseated: no feed row, but death truth and bookkeeping still land', () => {
    markRebaseUnseated();
    const { ctx, feedCalls, playerData, world } = makeKillCtx();
    onPlayerKill(ctx, 'shooter-1', 'victim-1', {});
    expect(feedCalls.length).toBe(0);
    expect(playerData.isDead).toBe(true);
    expect(playerData.health).toBe(0);
    expect(world.killCounts.get('shooter-1')).toBe(1);
    expect(world.deathCounts.get('victim-1')).toBe(1);
  });

  it('seated: feed row lands with the same event', () => {
    markRebaseUnseated();
    markTruthSeated();
    const { ctx, feedCalls, playerData } = makeKillCtx();
    onPlayerKill(ctx, 'shooter-1', 'victim-1', {});
    expect(feedCalls.length).toBe(1);
    expect(playerData.isDead).toBe(true);
  });
});
