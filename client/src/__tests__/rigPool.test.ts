import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as THREE from 'three';

const loadMock = vi.hoisted(() => vi.fn());

vi.mock('../gltfLoad.js', () => ({
  mkGltfLoader: (): object => ({}),
  loadGltfCached: loadMock,
}));

vi.mock('../core/Logger.js', () => ({
  Logger: { warn: vi.fn() },
}));

const flush = (): Promise<void> => new Promise((resolve): void => { setTimeout(resolve, 0); });

async function importPool() {
  vi.resetModules();
  return import('../entities/rigPool.js');
}

describe('rigPool warmRig', () => {
  beforeEach((): void => {
    loadMock.mockReset();
  });

  it('dedupes repeat warm calls for a variant', async (): Promise<void> => {
    loadMock.mockResolvedValue({ scene: new THREE.Group() });
    const pool = await importPool();

    pool.warmRig('scout', 1);
    pool.warmRig('scout', 1);

    expect(loadMock).toHaveBeenCalledTimes(1);
    await flush();
    expect(pool.takeRig('scout', new THREE.Group())).not.toBeNull();
  });

  it('allows a retry after the rig load fails', async (): Promise<void> => {
    loadMock.mockRejectedValueOnce(new Error('missing rig')).mockResolvedValueOnce({ scene: new THREE.Group() });
    const pool = await importPool();

    pool.warmRig('scout', 1);
    await flush();
    expect(loadMock).toHaveBeenCalledTimes(1);

    pool.warmRig('scout', 1);
    expect(loadMock).toHaveBeenCalledTimes(2);
    await flush();
    expect(pool.takeRig('scout', new THREE.Group())).not.toBeNull();
  });
});
