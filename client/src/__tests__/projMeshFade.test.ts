/* oxlint-disable typescript/no-explicit-any -- test pokes internal tags deliberately */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildProjectileMeshes, updateProjectileMesh, releaseProjectileInstance } from '../effects/projectileVisuals.js';
import { GONNE_CONFIG } from '../projectiles/gonneConfig.js';
import type { ProjectileConfig } from '../projectiles/types.js';

const TUMBLE = { x: 0, y: 0, z: 0 };

// Fade-enabled variant for the machinery tests - gonne itself flies
// without fade now (honest pop-in + shrunk mesh); the mechanism is
// config-generic and stays tested.
const FADE_CONFIG: ProjectileConfig = { ...GONNE_CONFIG, meshFadeIn: 0.1, meshFadeDelay: 0.05 };

function mkShell(config: ProjectileConfig = FADE_CONFIG): { scene: THREE.Scene; v: ReturnType<typeof buildProjectileMeshes> } {
  const scene = new THREE.Scene();
  const v = buildProjectileMeshes(scene, config, new THREE.Vector3(0, 0, 0));
  return { scene, v };
}

function step(v: ReturnType<typeof buildProjectileMeshes>, config = FADE_CONFIG, age: number): void {
  updateProjectileMesh(v.mesh, v.glowMesh, new THREE.Vector3(age, 0, 0),
    new THREE.Vector3(80, 0, 0), config, age, 0.53, TUMBLE, 0.016);
}

function poolMatrixScale(v: ReturnType<typeof buildProjectileMeshes>): number {
  const t = (v.mesh as any).__inst;
  const arr = t.pool.mesh.instanceMatrix.array;
  return arr[t.slot * 16]; // m11 = x scale
}

describe('projectile mesh fade-in pilot', (): void => {
  it('gonne pilot: honest pop-in + shrunk visual, no fade', (): void => {
    expect(GONNE_CONFIG.meshFadeIn).toBeUndefined();
    expect(GONNE_CONFIG.meshRampIn).toBe(false);
    expect(GONNE_CONFIG.meshScale! * GONNE_CONFIG.bodyRadius).toBeCloseTo(0.3, 2);
  });

  it('fading shell draws standalone, pool slot stays zeroed', (): void => {
    const { scene, v } = mkShell();
    expect(v.mesh.parent).toBe(scene); // scene-attached during the window
    expect((v.mesh.material as THREE.Material).transparent).toBe(true);
    expect((v.mesh as any).__fade).toBeTruthy();
    step(v, FADE_CONFIG, 0.1); // mid-ramp (after the 50ms invisible delay)
    expect(poolMatrixScale(v)).toBe(0); // pool instance invisible - no double render
    const op = (v.mesh.material as THREE.Material).opacity;
    expect(op).toBeGreaterThan(0.5); // fast-early curve: ~75% at t=0.5
    expect(op).toBeLessThan(1);
  });

  it('invisible through the delay, then fast-early ramp', (): void => {
    const { v } = mkShell();
    step(v, FADE_CONFIG, 0.04); // inside the 50ms delay
    expect((v.mesh.material as THREE.Material).opacity).toBe(0);
    step(v, FADE_CONFIG, 0.083); // a third into the ramp
    expect((v.mesh.material as THREE.Material).opacity).toBeGreaterThan(0.5);
  });

  it('joins the pool when the fade completes', (): void => {
    const { scene, v } = mkShell();
    const origMatCount = scene.children.length;
    step(v, FADE_CONFIG, 0.2); // past the 0.1s window
    expect((v.mesh as any).__fade).toBeUndefined();
    expect(v.mesh.parent).toBeNull(); // standalone mesh out of the scene
    expect(scene.children.length).toBeLessThan(origMatCount);
    expect(poolMatrixScale(v)).toBeGreaterThan(0); // pool instance now live
    expect((v.mesh.material as THREE.Material).transparent).toBe(false); // shared pool material restored
  });

  it('death mid-fade leaves no scene child, no fade tag, slot freed', (): void => {
    const { scene, v } = mkShell();
    step(v, FADE_CONFIG, 0.05);
    releaseProjectileInstance(v.mesh);
    expect(v.mesh.parent).toBeNull();
    expect((v.mesh as any).__fade).toBeUndefined();
    expect((v.mesh as any).__inst).toBeUndefined(); // slot released
    // The scene holds only the pool meshes again - the standalone is gone
    expect(scene.children.includes(v.mesh)).toBe(false);
  });

  it('non-fade weapons never enter the standalone path', (): void => {
    const plain = { ...GONNE_CONFIG, meshFadeIn: undefined, meshRampIn: true as const };
    const { v } = mkShell(plain);
    expect(v.mesh.parent).toBeNull(); // state-only, as before
    step(v, plain, 0.05);
    expect(poolMatrixScale(v)).toBeGreaterThan(0); // pooled from frame one
  });
});
