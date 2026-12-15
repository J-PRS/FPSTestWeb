import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { seedProcessedTemplate, processedTemplates } from '../entities/playerTemplates.js';
import { isLeakRetained } from '../core/leakWatch.js';

describe('processed player templates', () => {
  it('marks exact template resources as cache-owned without inheriting into clones', () => {
    const scene = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mesh);
    const variant = `vitest_template_${Math.random()}`;

    seedProcessedTemplate(variant, { scene, modelScale: 1, feetOffsetY: 0, lodGeoBuckets: null });

    expect(processedTemplates.get(variant)?.scene).toBe(scene);
    expect(isLeakRetained(mesh.geometry)).toBe(true);
    expect(isLeakRetained(mesh.material as THREE.Material)).toBe(true);
    expect(isLeakRetained(mesh.geometry.clone())).toBe(false);
  });
});
