import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CameraSpinout } from '../entities/playerSpinout.js';

describe('CameraSpinout', (): void => {
  it('rebuilds a NaN camera quaternion from finite yaw/pitch once', (): void => {
    const camera = new THREE.PerspectiveCamera();
    const host = { camera, yaw: 0.4, pitch: -0.2, pos: new THREE.Vector3(), thirdPerson: false, isDead: false };
    const spinout = new CameraSpinout(host);
    spinout.check(0.016);
    camera.quaternion.x = Number.NaN;
    spinout.check(0.016);
    const q = camera.quaternion;
    expect(Number.isFinite(q.x + q.y + q.z + q.w)).toBe(true);
    expect(camera.rotation.y).toBeCloseTo(0.4);
    expect(camera.rotation.x).toBeCloseTo(-0.2);
  });
});
