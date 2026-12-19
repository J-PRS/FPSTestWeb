import { describe, expect, it, vi } from 'vitest';
import { wireDeployables } from '../game/net/deployables.js';
import type { NetCtx } from '../game/net/ctx.js';

describe('deploy spawn ownership echo', () => {
  it('stamps owner and team onto an acknowledged local plant', () => {
    const item = { kind: 'hopper', dead: false, owner: undefined as string | undefined, team: undefined as string | undefined };
    const nm = {} as NetCtx['networkManager'];
    const deployables = {
      ackLocal: vi.fn(() => true),
      netEntries: vi.fn(() => [[82, item] as const]),
      remoteSpawn: vi.fn(),
    };
    const deps = {
      lazyNetworkManager: () => ({ getLocalPlayerId: () => 'player_1' }),
      entities: () => ({ deployables }),
    };
    wireDeployables({ deps, networkManager: nm } as unknown as NetCtx);

    nm.onDeploySpawn?.(82, 'player_1', 'hopper', { x: 1, y: 2, z: 3 }, 'bravo');

    expect(deployables.ackLocal).toHaveBeenCalledWith(82);
    expect(item.owner).toBe('player_1');
    expect(item.team).toBe('bravo');
    expect(deployables.remoteSpawn).not.toHaveBeenCalled();
  });

  it('the verdict eid acks the plant without waiting for the spawn echo', () => {
    const deployables = { ackLocal: vi.fn(() => true) };
    const nm = {} as NetCtx['networkManager'];
    const deps = {
      lazyNetworkManager: () => ({ getLocalPlayerId: () => 'player_1' }),
      entities: () => ({ deployables }),
    };
    wireDeployables({ deps, networkManager: nm } as unknown as NetCtx);
    nm.onDeployAck?.(91);
    expect(deployables.ackLocal).toHaveBeenCalledWith(91);
  });

  it('a refused verdict kills and refunds the local plant immediately', () => {
    const deployables = { refuseLocal: vi.fn() };
    const nm = {} as NetCtx['networkManager'];
    const deps = {
      lazyNetworkManager: () => ({ getLocalPlayerId: () => 'player_1' }),
      entities: () => ({ deployables }),
    };
    wireDeployables({ deps, networkManager: nm } as unknown as NetCtx);
    nm.onDeployRefuse?.();
    expect(deployables.refuseLocal).toHaveBeenCalled();
  });
});
