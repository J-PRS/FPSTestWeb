// Rope dart visual geometry extracted from Projectile.ts (file-size
// ratchet): the taut-line drawing math. Pure visual - the reel state
// machine stays on the projectile.

import * as THREE from 'three';
import { markLeakMaterialRetained, markLeakRetained } from '../core/leakWatch.js';

// Rope dart: shared geo/mat + scratch - one taut rod per live dart, so a
// per-dart allocation would be churn for a 5-vert cylinder.
// Visual only: once attached the rope may shorten but never stretch; a longer
// span detaches the thrower end and reels it back toward the anchor.
export const ROPE_REEL_S = 0.2;
const _ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 5, 1, false);
const _ropeMat = new THREE.MeshBasicMaterial({ color: 0x1A_14_0C });
markLeakRetained(_ropeGeo, true);
markLeakMaterialRetained(_ropeMat, true);
const _ropeV = new THREE.Vector3();
const _ropeUp = new THREE.Vector3(0, 1, 0);

export interface RopeHost {
  scene: THREE.Scene;
  ropeMesh: THREE.Mesh | null;
  rendered: THREE.Vector3;
  ropeTo: THREE.Vector3 | null;
  ropeLen: number;
  ropeHold: boolean;
  ropeRecall: boolean;
  ropeMax: number;
  readonly ropeFree: THREE.Vector3;
  readonly ropeReelFrom: THREE.Vector3;
  readonly ropeFromPos: THREE.Vector3;
  startRecall(): void;
}

export function drawRope(host: RopeHost, from: THREE.Vector3, camPos?: THREE.Vector3): void {

    if (!host.ropeMesh) {
      host.ropeMesh = new THREE.Mesh(_ropeGeo, _ropeMat);
      host.scene.add(host.ropeMesh);
    }
    host.ropeFromPos.copy(from);
    let a: THREE.Vector3 = from;
    let b: THREE.Vector3 = host.rendered;
    if (host.ropeRecall) {
      b = host.ropeFree;
    } else if (host.ropeHold) {
      a = host.ropeTo!;
      b = from;
      _ropeV.subVectors(from, a);
      const len = _ropeV.length();
      host.ropeMax = Math.max(host.ropeMax, len);
      if (host.ropeLen < 0 || len <= host.ropeLen + 0.02) {host.ropeLen = len;}
      else {
        // Span grew past the taut length (the reeled body overshot the
        // anchor): the line lets go and reels back from the anchor -
        // extending the free end to ropeMax here whipped the tip outward.
        host.startRecall();
        a = from; b = host.ropeFree;
      }
    }
    _ropeV.subVectors(b, a);
    const len = _ropeV.length();
    if (len < 0.01) { host.ropeMesh.visible = false; return; }
    host.ropeMesh.visible = true;
    _ropeV.divideScalar(len);
    // The own-rope start sits ~0.7m under the eye - inside that radius the
    // cylinder's near end is centimeters off the camera and its clipped
    // cross-section fills the screen as a black wedge down the axis.
    // Trim the visual start forward; ropeLen tautness math above keeps
    // the untrimmed endpoints.
    let startOff = 0;
    if (camPos && camPos.distanceTo(a) < 1.5) {
      // Fixed trim, not a distance solve: the rope points away from the
      // eye in the wedge case, so walking the start down the line is what
      // actually clears the near zone. 1.5m of a 20m+ rope is invisible.
      // CONSTANT, never length-proportional: len*0.5 let the visible
      // origin chase the dart up the line as the rope paid out (and slide
      // back during the reel) - the start must sit at a fixed offset from
      // the thrower or the rope reads as detached. A rope shorter than
      // the trim is inside the thrower's own body space: hide it, it
      // snaps taut when the dart clears the near zone.
      if (len <= 1.5) { host.ropeMesh.visible = false; return; }
      startOff = 1.5;
    }
    const visLen = len - startOff;
    host.ropeMesh.position.copy(a).addScaledVector(_ropeV, startOff + visLen * 0.5);
    host.ropeMesh.quaternion.setFromUnitVectors(_ropeUp, _ropeV);
    host.ropeMesh.scale.set(1, visLen, 1);
  }
