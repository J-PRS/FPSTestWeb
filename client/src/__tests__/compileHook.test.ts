import { describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { compileAtSpawn, pendingSpawn, registerCompileHook } from '../core/compileHook.js';

const obj = {} as THREE.Object3D;
const flush = (): Promise<void> => new Promise((resolve): void => { setTimeout(resolve, 0); });

describe('compileAtSpawn', (): void => {
  it('settles exactly once after a successful compile', async (): Promise<void> => {
    pendingSpawn.n = 0;
    registerCompileHook(async (): Promise<void> => {});
    let settled = 0;
    compileAtSpawn(obj, undefined, (): void => { settled += 1; });
    expect(pendingSpawn.n).toBe(1);
    await flush();
    expect(pendingSpawn.n).toBe(0);
    expect(settled).toBe(1);
  });

  it('settles exactly once after a rejected compile', async (): Promise<void> => {
    pendingSpawn.n = 0;
    registerCompileHook(async (): Promise<void> => { throw new Error('compile failed'); });
    let settled = 0;
    compileAtSpawn(obj, undefined, (): void => { settled += 1; });
    expect(pendingSpawn.n).toBe(1);
    await flush();
    expect(pendingSpawn.n).toBe(0);
    expect(settled).toBe(1);
  });

  it('settles exactly once when the hook throws before returning a promise', (): void => {
    pendingSpawn.n = 0;
    registerCompileHook(((): Promise<void> => { throw new Error('sync compile failed'); }) as () => Promise<void>);
    let settled = 0;
    compileAtSpawn(obj, undefined, (): void => { settled += 1; });
    expect(pendingSpawn.n).toBe(0);
    expect(settled).toBe(1);
  });
});
