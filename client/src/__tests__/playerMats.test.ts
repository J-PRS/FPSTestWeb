import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { releaseLeakResource, retainLeakResource } from '../core/leakWatch.js';
import { PlayerMats } from '../entities/playerMats.js';

describe('PlayerMats lifecycle', () => {
  it('disposeUnused drops replaced clones but preserves live body materials', () => {
    const root = new THREE.Group();
    const liveSrc = new THREE.MeshStandardMaterial();
    const deadSrc = new THREE.MeshStandardMaterial();
    const live = new THREE.Mesh(new THREE.BoxGeometry(), liveSrc);
    const dead = new THREE.Mesh(new THREE.BoxGeometry(), deadSrc);
    root.add(live, dead);
    const mats = new PlayerMats();
    mats.prep(live, false, false);
    mats.prep(dead, false, false);
    const liveClone = live.material as THREE.Material;
    const deadClone = dead.material as THREE.Material;
    expect(liveClone).not.toBe(liveSrc);
    expect(deadClone).not.toBe(deadSrc);

    // The atlas/blacken merge path swaps materials after the per-instance
    // clones exist. The replaced clone must not ride along until model death.
    dead.material = new THREE.MeshStandardMaterial();
    const rimClone = new THREE.MeshStandardMaterial();
    mats.extraRim.push(rimClone);
    const deadSpy = vi.spyOn(deadClone, 'dispose');
    const liveSpy = vi.spyOn(liveClone, 'dispose');
    const rimSpy = vi.spyOn(rimClone, 'dispose');
    mats.disposeUnused(root);

    expect(deadSpy).toHaveBeenCalledTimes(1);
    expect(liveSpy).not.toHaveBeenCalled();
    expect(rimSpy).toHaveBeenCalledTimes(1);
    expect(mats.extraRim).toHaveLength(0);
  });

  it('disposeUnused preserves temporarily owned swap baselines', () => {
    const root = new THREE.Group();
    const src = new THREE.MeshStandardMaterial();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), src);
    root.add(mesh);
    const mats = new PlayerMats();
    mats.prep(mesh, false, false);
    const clone = mesh.material as THREE.Material;
    mesh.material = new THREE.MeshStandardMaterial();

    retainLeakResource(clone); // ghost baseline ownership
    const spy = vi.spyOn(clone, 'dispose');
    try {
      mats.disposeUnused(root);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      releaseLeakResource(clone);
    }
    mats.disposeUnused(root);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
