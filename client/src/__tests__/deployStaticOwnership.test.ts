import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DeployJammer } from '../entities/DeployJammer.js';
import { DeployPad } from '../entities/DeployPad.js';
import { DeployInvstation } from '../entities/DeployInvstation.js';
import { DeployWatersphere } from '../entities/DeployWatersphere.js';
import { isLeakRetained } from '../core/leakWatch.js';
import type { Terrain } from '../world/terrain.js';

// Module-static deploy geometries/materials are deliberate cache-owned
// resources shared by every unit of a kind. Without the ownership mark,
// removing the last deployed unit makes leakWatch convict intentional
// statics as residue (the live 60s probe convicted DeployJammer exactly
// this way).

const terrain = {
  getHeight: (): number => 0,
  getNormal: (): THREE.Vector3 => new THREE.Vector3(0, 1, 0),
  addFieldRing: (): { intensity: number } => ({ intensity: 0 }),
  removeFieldRing: (): void => undefined,
} as unknown as Terrain;

function meshResources(root: THREE.Object3D): { geos: THREE.BufferGeometry[]; mats: THREE.Material[] } {
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  root.traverse((o): void => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) {return;}
    geos.push(mesh.geometry);
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {mats.push(m);}
  });
  return { geos, mats };
}

function expectOwnedStatics(root: THREE.Object3D): void {
  const { geos, mats } = meshResources(root);
  expect(geos.length).toBeGreaterThan(0);
  expect(mats.length).toBeGreaterThan(0);
  for (const g of geos) {expect(isLeakRetained(g)).toBe(true);}
  for (const m of mats) {expect(isLeakRetained(m)).toBe(true);}
}

describe('deploy module-static resource ownership', () => {
  it('marks plain-mesh deployable statics as cache-owned', (): void => {
    const scene = new THREE.Scene();
    const pos = new THREE.Vector3();
    const units = [
      new DeployJammer(scene, terrain, pos),
      new DeployPad(scene, terrain, pos),
      new DeployInvstation(scene, terrain, pos),
      new DeployWatersphere(scene, terrain, pos),
    ];
    expect(units.length).toBe(4);
    for (const unit of units) {
      expectOwnedStatics(unit.group);
      unit.dispose(scene);
    }
  });
});
