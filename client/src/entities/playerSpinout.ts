import * as THREE from 'three';
import { ChildLogger } from '../core/Logger.js';

const logger = new ChildLogger('Player');

type SpinoutHost = {
  camera: THREE.Camera;
  yaw: number;
  pitch: number;
  pos: THREE.Vector3;
  thirdPerson: boolean;
  isDead: boolean;
};

/** Camera discontinuity watchdog: a rotation jump over 35deg in one
 *  frame is a snap/teleport/NaN, not human input. Extracted from Player
 *  with its quaternion state so the detector stays self-contained. */
export class CameraSpinout {
  private prevCamQuat = new THREE.Quaternion();
  private camQuatValid = false;
  private spinoutCd = 0;

  constructor(private readonly host: SpinoutHost) {}

  reset(): void { this.camQuatValid = false; }

  check(dt: number, intentionalOrbit = false): void {
    const h = this.host;
    const q = h.camera.quaternion;
    // angleTo(NaN) is NaN - never >35 - so a poisoned quaternion spins
    // out silently forever. Recover the pose from yaw/pitch once.
    if (!Number.isFinite(q.x + q.y + q.z + q.w)) {
      logger.warn('Camera quaternion NaN - rebuilt from yaw/pitch', { yaw: h.yaw, pitch: h.pitch });
      // Rebuild from finite-ized yaw/pitch - a resync/poisoned state can
      // leave either NaN, and rebuilding with NaN would re-poison it.
      const y = Number.isFinite(h.yaw) ? h.yaw : 0;
      const p = Number.isFinite(h.pitch) ? h.pitch : 0;
      h.camera.rotation.set(p, y, 0, 'YXZ');
      this.camQuatValid = false;
      return;
    }
    if (this.camQuatValid && this.spinoutCd <= 0 && !intentionalOrbit) {
      const deg = q.angleTo(this.prevCamQuat) * 180 / Math.PI;
      if (deg > 35) {
        this.spinoutCd = 0.5; // throttle - a stuck spinout spams otherwise
        logger.warn(`Camera spinout ${deg.toFixed(1)}deg/frame`, {
          pos: `(${h.pos.x.toFixed(1)},${h.pos.y.toFixed(1)},${h.pos.z.toFixed(1)})`,
          yaw: h.yaw.toFixed(3), pitch: h.pitch.toFixed(3),
          dt: dt.toFixed(4), thirdPerson: h.thirdPerson, dead: h.isDead,
        });
      }
    }
    this.spinoutCd -= dt;
    this.prevCamQuat.copy(q);
    this.camQuatValid = true;
  }
}
