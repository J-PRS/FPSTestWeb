import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { GLTFLoader, GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadGltfCached } from '../gltfLoad.js';
import { isLeakRetained } from '../core/leakWatch.js';

describe('loadGltfCached', () => {
  it('marks successful cache entries as intentional template retention', async () => {
    const scene = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mesh);
    const gltf = { scene, animations: [] } as unknown as GLTF;
    const loader = {
      load: (_url: string, onLoad: (g: GLTF) => void): void => { onLoad(gltf); },
    } as unknown as GLTFLoader;

    await loadGltfCached(loader, `test-cache-${Math.random()}.glb`);

    expect(isLeakRetained(scene)).toBe(false);
    expect(isLeakRetained(mesh.geometry)).toBe(true);
    expect(isLeakRetained(mesh.material as THREE.Material)).toBe(true);
  });
});
