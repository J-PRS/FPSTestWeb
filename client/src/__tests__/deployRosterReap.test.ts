// Regression: the deploy worldState replay used to arrive as per-row
// deploySpawn edges - additive only. A client that missed a deployGone
// (reconnect blackout, alt-tab) kept the stranded replica forever and
// the deploy hash lane re-warned on every check (live evidence
// 2026-12-18: #54/#55 stranded across 12 checks, 5 object heals unable
// to converge). The replay is now one membership-complete deployRoster
// frame and the handler reconciles: spawn what the server lists, reap
// what it doesn't.
import { describe, expect, it, vi } from 'vitest';
import { wireDeployables } from '../game/net/deployables.js';
import type { NetCtx } from '../game/net/ctx.js';

function mk(stateful = true) {
  const replicas = new Map<number, { kind: string; owner: string; dead: boolean }>();
  const deployables = {
    ackLocal: vi.fn(() => false),
    netEntries: vi.fn(() => [...replicas.entries()]),
    remoteReplicas: vi.fn(() => replicas),
    remoteSpawn: vi.fn((id: number, d: { kind: string; owner: string }) => {
      if (stateful) {replicas.set(id, { kind: d.kind, owner: d.owner, dead: false });}
    }),
    remoteRemove: vi.fn((id: number) => { replicas.delete(id); }),
    applyDeployHp: vi.fn(),
    cullOwn: vi.fn(),
  };
  const nm = {} as NetCtx['networkManager'];
  const deps = {
    lazyNetworkManager: () => ({ getLocalPlayerId: () => 'player_1' }),
    entities: () => ({ deployables }),
    lazyDemoManager: () => undefined,
    world: { remotePlayers: new Map() },
  };
  wireDeployables({ deps, networkManager: nm } as unknown as NetCtx);
  return { nm, deployables, replicas };
}

describe('deploy roster reconcile', () => {
  it('reaps a stranded replica the server roster no longer lists', () => {
    const { nm, deployables, replicas } = mk();
    // Two live replicas - the second one's deployGone never landed.
    replicas.set(54, { kind: 'mine', owner: 'enemy', dead: false });
    replicas.set(55, { kind: 'turret', owner: 'enemy', dead: false });

    nm.onDeployRoster?.([
      { id: 54, owner: 'enemy', kind: 'mine', pos: { x: 1, y: 2, z: 3 } },
    ]);

    expect(replicas.has(54)).toBe(true);
    expect(replicas.has(55)).toBe(false); // stranded - reaped
    expect(deployables.remoteRemove).toHaveBeenCalledWith(55);
  });

  it('spawns replicas the server lists but the client missed', () => {
    const { nm, deployables, replicas } = mk();
    nm.onDeployRoster?.([
      { id: 66, owner: 'enemy', kind: 'turret', pos: { x: 1, y: 2, z: 3 }, hp: 80, armor: 0 },
    ]);
    // hp/armor ride the spawn opts for remote-owned rows - the replica
    // is born at wire truth, not at full hp awaiting a deployHp echo.
    expect(deployables.remoteSpawn).toHaveBeenCalledWith(66, expect.objectContaining({ kind: 'turret', hp: 80, armor: 0 }));
    expect(replicas.has(66)).toBe(true);
  });

  it('evicts a kind/owner mismatch squatting on a reused id', () => {
    const { nm, deployables, replicas } = mk();
    replicas.set(70, { kind: 'mine', owner: 'someone-else', dead: false });
    nm.onDeployRoster?.([
      { id: 70, owner: 'enemy', kind: 'turret', pos: { x: 1, y: 2, z: 3 } },
    ]);
    expect(deployables.remoteRemove).toHaveBeenCalledWith(70);
    expect(replicas.get(70)?.kind).toBe('turret');
  });

  it('an empty roster reaps everything - full blackout truth', () => {
    const { nm, replicas } = mk();
    replicas.set(54, { kind: 'mine', owner: 'enemy', dead: false });
    nm.onDeployRoster?.([]);
    expect(replicas.size).toBe(0);
  });
});
