import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { EffectsManager } from '../effects/effects.js';

describe('EffectsManager instanced particle buckets', (): void => {
  it('renders with the cloned geometry carrying per-instance alpha', (): void => {
    const scene = new THREE.Scene();
    const fx = new EffectsManager(scene);
    const particle = fx.alloc(
      fx.sharedGeo,
      new THREE.Vector3(1, 2, 3),
      new THREE.Vector3(),
      1,
      new THREE.Color(0xFF_FF_FF),
      { opacity: 0.7 },
    );
    expect(particle).not.toBeNull();
    fx.update(0.001);

    const mesh = scene.children.find((o): o is THREE.InstancedMesh => (o as THREE.InstancedMesh).isInstancedMesh === true);
    expect(mesh).toBeDefined();
    const alpha = mesh!.geometry.getAttribute('aAlpha') as THREE.InstancedBufferAttribute | undefined;
    expect(alpha).toBeDefined();
    expect(Array.from(alpha!.array).some((v): boolean => v > 0)).toBe(true);
  });
});
