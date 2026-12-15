import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { mergeWeaponStatics } from '../entities/viewmodel/vmMerge.js';
import { installLeakWatch, leakCensus, registerLeakWatchScene, resetLeakWatch, scanLeakWatchNow } from '../core/leakWatch.js';
import { bakeWearOnly } from '../effects/vertexAO.js';

function box(mat: THREE.Material, geo = new THREE.BoxGeometry(0.1, 0.1, 0.1)): THREE.Mesh {
  return new THREE.Mesh(geo, mat);
}

describe('mergeWeaponStatics resource lifetime', () => {
  it('disposes retired source geometry after baking merged clones', () => {
    const root = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial();
    const meshes = [box(mat), box(mat), box(mat)];
    const spies = meshes.map((m) => vi.spyOn(m.geometry, 'dispose'));
    for (const m of meshes) {root.add(m);}

    expect(mergeWeaponStatics(root)).toBe(2);
    for (const spy of spies) {expect(spy).toHaveBeenCalledTimes(1);}
    expect(root.children).toHaveLength(1);
  });

  it('keeps shared source geometry while a non-merged mesh still uses it', () => {
    const root = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial();
    const shared = new THREE.BoxGeometry(0.1, 0.1, 0.1);
    const victimA = box(mat, shared);
    const victimB = box(mat);
    const victimC = box(mat);
    const keeper = box(mat, shared);
    keeper.name = 'muzzle'; // keep-names stay animated/bespoke and are not victims
    const spy = vi.spyOn(shared, 'dispose');
    for (const m of [victimA, victimB, victimC, keeper]) {root.add(m);}

    mergeWeaponStatics(root);
    expect(spy).not.toHaveBeenCalled();
  });

  it('retired overlay geometry deregisters instead of becoming leak noise', () => {
    resetLeakWatch();
    const world = new THREE.Scene();
    const overlay = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const root = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial();
    for (let i = 0; i < 3; i += 1) {root.add(box(mat));}
    camera.add(root);
    overlay.add(camera);

    installLeakWatch(world);
    registerLeakWatchScene(overlay);
    scanLeakWatchNow();
    const before = leakCensus().tracked;
    bakeWearOnly(root); // the real boot path converts indexed parts before the merge
    mergeWeaponStatics(root);
    scanLeakWatchNow();

    expect(leakCensus().tracked).toBeLessThan(before);
    expect(leakCensus().orphansNow).toBe(0);
    resetLeakWatch();
  });
});
