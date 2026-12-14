import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PlayerOutline } from '../entities/playerOutline.ts';

function makeSkinnedMesh(): { root: THREE.Group; mesh: THREE.SkinnedMesh } {
  const root = new THREE.Group();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
  ]), 3));
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(12), 4));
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

function hullCount(root: THREE.Object3D, source: THREE.Object3D): number {
  return root.children.filter((o): boolean => o !== source && (o as THREE.SkinnedMesh).isSkinnedMesh).length;
}

describe('PlayerOutline', (): void => {
  it('builds, invalidates, rebuilds, and disposes hulls without orphaned meshes', (): void => {
    const { root, mesh } = makeSkinnedMesh();
    const outline = new PlayerOutline();

    expect(outline.set(16_711_680, root, [mesh], null)).toBe(true);
    expect(hullCount(root, mesh)).toBe(1);
    const mat = outline.material;
    expect(mat?.color.getHex()).toBe(16_711_680);

    outline.invalidate();
    expect(hullCount(root, mesh)).toBe(0);
    expect(outline.set(16_711_680, root, [mesh], null)).toBe(true);
    expect(hullCount(root, mesh)).toBe(1);

    const dispose = vi.spyOn(mat!, 'dispose');
    outline.dispose();
    expect(hullCount(root, mesh)).toBe(0);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(outline.material).toBeNull();
  });

  it('includes simple gun meshes in the silhouette set', (): void => {
    const { root, mesh } = makeSkinnedMesh();
    const gun = new THREE.Group();
    const gunMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    gun.add(gunMesh);
    const outline = new PlayerOutline();

    outline.set(16_711_680, root, [mesh], gun);

    expect(gun.children.length).toBe(2);
    expect(gun.children[1]).not.toBe(gunMesh);
  });
});
