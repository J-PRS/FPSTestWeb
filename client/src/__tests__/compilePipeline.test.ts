import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { makeCompilePipeline } from '../core/compilePipeline.js';

interface FakeRenderer {
  renderer: THREE.WebGLRenderer;
  compile: ReturnType<typeof vi.fn>;
  initTexture: ReturnType<typeof vi.fn>;
  targets: unknown[];
}

function fakeRenderer(programs: unknown[] = [], khr = false, compileImpl?: () => void): FakeRenderer {
  const targets: unknown[] = [];
  const compile = vi.fn(compileImpl ?? ((): void => undefined));
  const initTexture = vi.fn();
  const renderer = {
    info: { programs },
    getContext: (): { getExtension: () => object | null } => ({ getExtension: (): object | null => khr ? {} : null }),
    setRenderTarget: (target: unknown): void => { targets.push(target); },
    compile,
    initTexture,
  } as unknown as THREE.WebGLRenderer;
  return { renderer, compile, initTexture, targets };
}

const tick = (): Promise<void> => new Promise((resolve): void => { setTimeout(resolve, 0); });

describe('compilePipeline', (): void => {
  it('compiles linear and canvas keyspaces, then restores the canvas target', async (): Promise<void> => {
    const rig = fakeRenderer();
    const pipe = makeCompilePipeline(rig.renderer, new THREE.Scene(), new THREE.PerspectiveCamera());
    const texture = new THREE.Texture();
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ map: texture }));

    await pipe.compileParallel(mesh);

    expect(rig.compile).toHaveBeenCalledTimes(2);
    expect(rig.targets.length).toBe(2);
    expect(rig.targets[0]).not.toBeNull();
    expect(rig.targets[1]).toBeNull();
    expect(rig.initTexture).toHaveBeenCalledTimes(1);
    expect(rig.initTexture).toHaveBeenCalledWith(texture);
  });

  it('records fresh compile keys even when KHR polling is unavailable', async (): Promise<void> => {
    const w = window as unknown as { __compileKeys?: { t: number; key: string }[] };
    w.__compileKeys = [];
    const prog = { cacheKey: 'prog-no-khr' };
    const programs: unknown[] = [];
    const rig = fakeRenderer(programs, false, (): void => {
      if (!programs.includes(prog)) {programs.push(prog);}
    });
    const pipe = makeCompilePipeline(rig.renderer, new THREE.Scene(), new THREE.PerspectiveCamera());

    try {
      await pipe.compileParallel(new THREE.Group());
      expect(w.__compileKeys.map((row): string => row.key)).toEqual(['prog-no-khr']);
    } finally {
      delete w.__compileKeys;
    }
  });

  it('serializes overlapping passes behind the in-flight KHR wait', async (): Promise<void> => {
    let ready = false;
    const prog = { cacheKey: 'prog-a', isReady: (): boolean => ready };
    const programs: unknown[] = [];
    const rig = fakeRenderer(programs, true, (): void => {
      if (!programs.includes(prog)) {programs.push(prog);}
    });
    const pipe = makeCompilePipeline(rig.renderer, new THREE.Scene(), new THREE.PerspectiveCamera());
    const obj = new THREE.Group();

    const first = pipe.compileParallel(obj);
    const second = pipe.compileParallel(obj);
    await tick();
    expect(rig.compile).toHaveBeenCalledTimes(2);

    ready = true;
    await first;
    await second;
    expect(rig.compile).toHaveBeenCalledTimes(4);
  });
});
