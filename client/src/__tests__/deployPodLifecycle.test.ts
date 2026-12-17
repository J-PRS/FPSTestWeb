import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Deployables } from '../game/deployables.js';

function bareDeployables(): { d: Deployables; pods: unknown[] } {
  const d = Object.create(Deployables.prototype) as Deployables;
  const terrain = {
    getRenderedHeight: (): number => Number.NEGATIVE_INFINITY,
    getNormal: (): THREE.Vector3 => new THREE.Vector3(0, 1, 0),
  };
  (d as unknown as { deps: unknown }).deps = {
    scene: new THREE.Scene(),
    lazyTerrain: () => terrain,
  };
  const pods: unknown[] = [];
  (d as unknown as { pods: unknown[] }).pods = pods;
  return { d, pods };
}

function pod(): { kind: string; ttl: number; landed: boolean; pos: THREE.Vector3; vel: THREE.Vector3 } {
  return { kind: 'hopper', ttl: 8, landed: false, pos: new THREE.Vector3(0, 1000, 0), vel: new THREE.Vector3() };
}

describe('deploy pod lifecycle', () => {
  it('catches wall time up in sim-sized slices instead of stretching TTL under occlusion', () => {
    const { d, pods } = bareDeployables();
    const p = pod();
    pods.push(p);
    (d as unknown as { tickPods(dt: number, wallDt: number): void }).tickPods(0.05, 1);
    expect(p.ttl).toBeCloseTo(7, 5);
    expect(pods).toHaveLength(1);
  });

  it('fizzles a throwing pod body instead of freezing it airborne forever', () => {
    const { d, pods } = bareDeployables();
    const p = {
      ...pod(),
      item: {
        pos: new THREE.Vector3(),
        group: new THREE.Group(),
        tickUnfold: (): void => { throw new Error('fault'); },
        dispose: (): void => undefined,
      },
    };
    pods.push(p);
    (d as unknown as { tickPods(dt: number): void }).tickPods(1 / 60);
    expect(pods).toHaveLength(0);
  });
});
