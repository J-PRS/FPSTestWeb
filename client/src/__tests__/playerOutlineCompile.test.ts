import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PlayerModel } from '../entities/PlayerModel.ts';
import { registerCompileHook } from '../core/compileHook.js';

function makeRiggedModel(): { root: THREE.Group; mesh: THREE.SkinnedMesh } {
  const root = new THREE.Group();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
  ]), 3));
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array([
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ]), 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array([
    1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
  ]), 4));
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial());
  const bone = new THREE.Bone();
  mesh.add(bone);
  mesh.bind(new THREE.Skeleton([bone]));
  root.add(mesh);
  return { root, mesh };
}

describe('player outline compile coverage', (): void => {
  it('compiles hull materials immediately when an outline is first built after reveal', (): void => {
    const compiled: THREE.Object3D[] = [];
    registerCompileHook(async (obj): Promise<void> => { compiled.push(obj); });
    const { root, mesh } = makeRiggedModel();
    const pm = new PlayerModel(new THREE.Scene(), 'scout') as unknown as {
      model: THREE.Group | null;
      skinnedMeshes: THREE.SkinnedMesh[];
      setOutline(hex: number | null): void;
    };
    pm.model = root;
    pm.skinnedMeshes.push(mesh);

    pm.setOutline(16_711_680);

    expect(root.children.filter((o): boolean => o !== mesh && (o as THREE.SkinnedMesh).isSkinnedMesh).length).toBe(1);
    expect(compiled).toEqual([root]);
  });

  it('lets batch-warmed rigs build hulls without queueing redundant compiles', (): void => {
    const compiled: THREE.Object3D[] = [];
    registerCompileHook(async (obj): Promise<void> => { compiled.push(obj); });
    const { root, mesh } = makeRiggedModel();
    const pm = new PlayerModel(new THREE.Scene(), 'scout') as unknown as {
      model: THREE.Group | null;
      skinnedMeshes: THREE.SkinnedMesh[];
      setOutline(hex: number | null, opts?: { compileLate?: boolean }): void;
    };
    pm.model = root;
    pm.skinnedMeshes.push(mesh);

    pm.setOutline(16_711_680, { compileLate: false });

    expect(root.children.filter((o): boolean => o !== mesh && (o as THREE.SkinnedMesh).isSkinnedMesh).length).toBe(1);
    expect(compiled).toEqual([]);
  });
});
