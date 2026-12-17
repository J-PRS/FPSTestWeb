import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as THREE from 'three';

const loadMock = vi.hoisted(() => vi.fn());
const markMock = vi.hoisted(() => vi.fn());

vi.mock('../gltfLoad.js', () => ({
  mkGltfLoader: (): object => ({}),
  loadGltfCached: loadMock,
}));

vi.mock('../core/Logger.js', () => ({
  Logger: { warn: vi.fn() },
}));

vi.mock('../core/leakWatch.js', () => ({
  markLeakPooled: markMock,
}));

vi.mock('../entities/playerTemplates.js', () => ({
  processedTemplates: new Map(),
  prefetchTemplate: vi.fn((): Promise<boolean> => Promise.resolve(false)),
}));

const flush = (): Promise<void> => new Promise((resolve): void => { setTimeout(resolve, 0); });

async function importPool() {
  vi.resetModules();
  return import('../entities/rigPool.js');
}

describe('rigPool warmRig', () => {
  beforeEach((): void => {
    loadMock.mockReset();
    markMock.mockReset();
  });

  it('dedupes repeat warm calls for a variant', async (): Promise<void> => {
    loadMock.mockResolvedValue({ scene: new THREE.Group() });
    const pool = await importPool();

    pool.warmRig('scout', 1);
    pool.warmRig('scout', 1);

    await flush();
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
    await flush();
    expect(loadMock).toHaveBeenCalledTimes(2);
    await flush();
    expect(pool.takeRig('scout', new THREE.Group())).not.toBeNull();
  });

  it('marks shelved rigs pooled only until a player takes them', async (): Promise<void> => {
    loadMock.mockResolvedValue({ scene: new THREE.Group() });
    const pool = await importPool();

    pool.warmRig('scout', 1);
    await flush();
    const shelved = markMock.mock.calls.find((call): boolean => call[1] === true)?.[0] as THREE.Group | undefined;
    expect(shelved).toBeInstanceOf(THREE.Group);

    markMock.mockClear();
    const taken = pool.takeRig('scout', new THREE.Group());
    expect(taken).toBe(shelved);
    expect(markMock).toHaveBeenCalledWith(taken, false);

    await flush();
    const refill = markMock.mock.calls.find((call): boolean => call[1] === true)?.[0] as THREE.Group | undefined;
    expect(refill).toBeInstanceOf(THREE.Group);
    expect(refill).not.toBe(taken);
  });
});
