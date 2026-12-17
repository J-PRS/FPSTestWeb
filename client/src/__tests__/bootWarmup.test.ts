import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { BootWarmup } from '../game/bootWarmup.js';

function frames(gate: BootWarmup, count: number, seconds = 1 / 60): void {
  for (let frame = 0; frame < count; frame += 1) {gate.tick(seconds);}
}

describe('boot warmup', (): void => {
  it('releases all early waiters once the stable window fills', async (): Promise<void> => {
    const gate = new BootWarmup();
    const resolved = vi.fn();
    const first = gate.whenStable().then(resolved);
    const second = gate.whenStable().then(resolved);
    frames(gate, 29);
    await Promise.resolve();
    expect(gate.released).toBe(false);
    expect(resolved).not.toHaveBeenCalled();
    gate.tick(1 / 60);
    await Promise.all([first, second]);
    expect(gate.released).toBe(true);
    expect(resolved).toHaveBeenCalledTimes(2);
  });

  it('releases without waiters and serves late callers', async (): Promise<void> => {
    const gate = new BootWarmup();
    frames(gate, 30);
    expect(gate.released).toBe(true);
    gate.tick(0.1);
    await gate.whenStable();
    expect(gate.released).toBe(true);
  });

  it('uses the wall-clock cap on a persistently slow machine', async (): Promise<void> => {
    const gate = new BootWarmup();
    const waiting = gate.whenStable();
    // 39 slow frames ≈ 3.9s - under the 4s cap, still gated.
    frames(gate, 39, 0.1);
    expect(gate.released).toBe(false);
    gate.tick(0.1); // 4.0s - the cap drops the veil regardless of stability
    await waiting;
    expect(gate.released).toBe(true);
  });

  it('tolerates occasional slow frames but requires a majority-stable window', (): void => {
    const gate = new BootWarmup();
    // Fill the window with mostly slow frames - should NOT release.
    frames(gate, 20, 0.1);
    frames(gate, 10, 1 / 60);
    expect(gate.released).toBe(false);
    // Now make the window majority-stable.
    frames(gate, 20, 1 / 60);
    expect(gate.released).toBe(true);
  });

  it('session veil drop starts observation even before boot release', (): void => {
    const gate = new BootWarmup();
    gate.tick(1 / 60, undefined, undefined, undefined, true);
    gate.tick(1 / 60, undefined, undefined, undefined, false);
    expect(gate.released).toBe(false);
    expect(gate.observing).toBe(true);
    expect((gate as unknown as { observeS: number }).observeS).toBeGreaterThan(0);
  });

  it('post-release observation waits for the session veil to drop', (): void => {
    const gate = new BootWarmup();
    frames(gate, 30);
    expect(gate.released).toBe(true);
    for (let frame = 0; frame < 20; frame += 1) {gate.tick(1 / 60, undefined, undefined, undefined, true);}
    expect((gate as unknown as { observeS: number }).observeS).toBe(0);
    gate.tick(1 / 60, undefined, undefined, undefined, false);
    expect((gate as unknown as { observeS: number }).observeS).toBeGreaterThan(0);
  });

  it('frozen tab: releases on wall clock with zero frames ticked', async (): Promise<void> => {
    vi.useFakeTimers();
    try {
      const gate = new BootWarmup();
      const waiting = gate.whenStable();
      // No tick() ever runs - rAF is dead in a hidden/occluded tab.
      await vi.advanceTimersByTimeAsync(4900);
      expect(gate.released).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      await waiting;
      expect(gate.released).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('pinMaterials', () => {
  it('neuters material dispose and dedupes', async (): Promise<void> => {
    const { pinMaterials } = await import('../game/bootWarmup.ts');
    const mat = { dispose(): void { disposed.push(1); } };
    const disposed: number[] = [];
    const mesh = { material: mat };
    const root = { traverse(cb: (o: unknown) => void): void { cb(mesh); } };
    pinMaterials(root as never);
    pinMaterials(root as never); // second pass must not double-wrap
    mat.dispose();
    expect(disposed.length).toBe(0);
  });

  it('reports a carrier again when its pinned material mutates to a new shader key', async (): Promise<void> => {
    const { pinMaterials, pinStats } = await import('../game/bootWarmup.ts');
    const mutationsBefore = pinStats.mutations;
    let hook = 'plain';
    const mat = {
      customProgramCacheKey: (): string => hook,
      dispose(): void { return; },
    };
    const mesh = { material: mat };
    const root = { traverse(cb: (o: unknown) => void): void { cb(mesh); } };
    const first: object[] = [];
    pinMaterials(root as never, first);
    expect(first).toEqual([mesh]);

    hook = 'team-rim';
    const second: object[] = [];
    pinMaterials(root as never, second);
    expect(second).toEqual([mesh]);
    expect(pinStats.mutations).toBe(mutationsBefore + 1);
  });

  it('splits one material across carrier program shapes', async (): Promise<void> => {
    const { pinMaterials } = await import('../game/bootWarmup.ts');
    const mat = { name: 'carrier-shape-test', dispose(): void { return; } };
    const plain = { material: mat, geometry: { attributes: { position: {}, normal: {}, uv: {} } } };
    const instanced = { ...plain, isInstancedMesh: true, instanceColor: {} };
    const root = { traverse(cb: (o: unknown) => void): void { cb(plain); cb(instanced); } };
    const carriers: object[] = [];
    pinMaterials(root as never, carriers);
    expect(carriers).toEqual([plain, instanced]);
  });
});

describe('precompileSceneHDR', () => {
  it('compiles canvas-output keys only when the caller renders direct-to-canvas', async (): Promise<void> => {
    const { precompileSceneHDR } = await import('../game/bootWarmup.ts');
    const targets: unknown[] = [];
    const compileTargets: (unknown)[] = [];
    let bound: unknown = 'unset';
    const renderer = {
      info: { programs: [] },
      setRenderTarget(target: unknown): void { bound = target; targets.push(target); },
      compile(): void { compileTargets.push(bound); },
    };
    const carrier = new THREE.Group();
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera();

    precompileSceneHDR(renderer as never, [carrier], scene, cam);
    expect(compileTargets.filter((t): boolean => t === null).length).toBe(0);

    compileTargets.length = 0;
    precompileSceneHDR(renderer as never, [carrier], scene, cam, true);
    expect(compileTargets.filter((t): boolean => t === null).length).toBe(1);
    expect(compileTargets.length).toBe(2);
    expect(targets[targets.length - 1]).toBeNull();
  });
});

describe('compileKeyDiagnostics', () => {
  it('separates never-covered post-veil programs from compile-release churn', async (): Promise<void> => {
    const { compileKeyDiagnostics } = await import('../game/bootWarmup.ts');
    const w = window as unknown as {
      __compileKeys?: { t: number; key: string }[];
      __postVeilProgs?: { at: number; key: string }[];
      __renderCompileKeys?: { at: number; key: string }[];
    };
    w.__compileKeys = [{ t: 1, key: 'basic,old,hull' }];
    w.__postVeilProgs = [
      { at: 2, key: 'basic,old,hull' },
      { at: 3, key: 'lambert,new,rim' },
    ];
    w.__renderCompileKeys = [{ at: 113, key: 'physical,late,grunge' }];
    try {
      const diag = compileKeyDiagnostics();
      expect(diag.postVeilRecompiled).toBe(1);
      expect(diag.postVeilUncovered).toBe(2);
      expect(diag.postVeilKeyLog).toBe(3);
      expect(String(diag.postVeilRecompiled0)).toContain('basic:hull');
      expect(String(diag.postVeilUncovered0)).toContain('lambert:rim');
      expect(String(diag.postVeilUncovered0)).toContain('physical:grunge');
    } finally {
      delete w.__compileKeys;
      delete w.__postVeilProgs;
      delete w.__renderCompileKeys;
    }
  });
});
