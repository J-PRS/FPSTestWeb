import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PlayerGhost } from '../entities/playerGhost.ts';

function makeModel(): { model: THREE.Group; mesh: THREE.Mesh; outlineMesh: THREE.Mesh; source: THREE.MeshBasicMaterial; outline: THREE.MeshBasicMaterial } {
  const model = new THREE.Group();
  const source = new THREE.MeshBasicMaterial({ color: 0x33_33_33 });
  const outline = new THREE.MeshBasicMaterial({ color: 16_711_680 });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), source);
  const outlineMesh = new THREE.Mesh(new THREE.BoxGeometry(), outline);
  model.add(mesh, outlineMesh);
  return { model, mesh, outlineMesh, source, outline };
}

describe('PlayerGhost', (): void => {
  it('swaps translucent variants without mutating sources, then restores originals', (): void => {
    const { model, mesh, source, outline } = makeModel();
    const ghost = new PlayerGhost();

    ghost.set(true, model, outline, 0);

    expect(mesh.material).not.toBe(source);
    expect((mesh.material as THREE.Material).transparent).toBe(true);
    expect((mesh.material as THREE.Material).opacity).toBeCloseTo(0.28);
    expect(source.transparent).toBe(false);
    const disposeVariant = vi.spyOn(mesh.material as THREE.Material, 'dispose');

    ghost.set(false, model, outline, 0);
    expect(mesh.material).toBe(source);
    expect(disposeVariant).toHaveBeenCalledTimes(1);
  });

  it('shares variants across simultaneous activations and disposes only at zero refs', (): void => {
    const first = makeModel();
    const secondModel = new THREE.Group();
    const secondMesh = new THREE.Mesh(new THREE.BoxGeometry(), first.source);
    secondModel.add(secondMesh);
    const ghostA = new PlayerGhost();
    const ghostB = new PlayerGhost();

    ghostA.set(true, first.model, first.outline, 0);
    ghostB.set(true, secondModel, null, 0);
    expect(secondMesh.material).toBe(first.mesh.material);
    const disposeVariant = vi.spyOn(first.mesh.material as THREE.Material, 'dispose');

    ghostA.set(false, first.model, first.outline, 0);
    expect(disposeVariant).not.toHaveBeenCalled();
    ghostB.set(false, secondModel, null, 0);
    expect(disposeVariant).toHaveBeenCalledTimes(1);
  });

  it('excludes the outline material and rekeys worn variants on rim refresh', (): void => {
    const { model, mesh, outlineMesh, outline } = makeModel();
    const ghost = new PlayerGhost();

    ghost.set(true, model, outline, 0);
    expect(outlineMesh.material).toBe(outline);
    const first = mesh.material;
    const disposeFirst = vi.spyOn(first as THREE.Material, 'dispose');
    ghost.refreshRim(16_711_680);
    expect(mesh.material).not.toBe(first);
    expect(disposeFirst).toHaveBeenCalledTimes(1);

    ghost.set(false, model, outline, 16_711_680);
    expect(mesh.material).not.toBe(first);
  });
});
