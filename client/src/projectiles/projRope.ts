// Rope dart visual geometry extracted from Projectile.ts (file-size
// ratchet): the rope drawing math. Pure visual - the reel state machine
// stays on the projectile.
//
// The rope is an InstancedMesh of short cylinder segments laid along the
// thrower->dart line. A perpendicular sine offset waves it: a damped
// unfurl ripple right after launch (the line paying out), then a harder
// whip spike on attach (the snap-taut) - both decay to a dead-straight
// taut line for the reel. Amplitude ~0 reads identical to the old single
// cylinder, so the wave windows are the only time the extra segments show.

import * as THREE from 'three';
import { markLeakMaterialRetained, markLeakRetained } from '../core/leakWatch.js';

// Visual only: once attached the rope may shorten but never stretch; a longer
// span detaches the thrower end and reels it back toward the anchor.
export const ROPE_REEL_S = 0.12;
const _ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 5, 1, false);
const _ropeMat = new THREE.MeshBasicMaterial({ color: 0x1A_14_0C });
markLeakRetained(_ropeGeo, true);
markLeakMaterialRetained(_ropeMat, true);
const _ropeV = new THREE.Vector3();
const _ropeX = new THREE.Vector3(1, 0, 0);
const _ropeSide = new THREE.Vector3();
const _ropePA = new THREE.Vector3();
const _ropePB = new THREE.Vector3();
const _ropeDir = new THREE.Vector3();
const _ropeMid = new THREE.Vector3();
const _ropeM4 = new THREE.Matrix4();
const _ropeQ = new THREE.Quaternion();
const _ropeScl = new THREE.Vector3(1, 1, 1);
const _ropeZero = new THREE.Matrix4().makeScale(0, 0, 0);
const _ropeUp = new THREE.Vector3(0, 1, 0);
// Safety sphere around the camera: the thrower end sits ~0.7m under the
// eye, so on steep shots the rope passes within centimeters of the lens
// and the clipped tube reads as a black wedge. Segments inside are hidden.
const ROPE_CAM_R = 0.3;
// Segment length target - ~7 segments per wave period keeps the ripple
// readable; count is capped so a max-range dart stays cheap.
const ROPE_SEG_LEN = 0.7;
const ROPE_MAX_SEG = 128;
// Wave tuning: lambda = spatial period (m), W = temporal rate (rad/s -
// higher = faster travel), TAU = amplitude decay (s), AMP = peak offset (m).
const ROPE_WAVE_LAMBDA = 4;
const ROPE_WAVE_LAUNCH_W = 22;
const ROPE_WAVE_LAUNCH_TAU = 0.22;
const ROPE_WAVE_ATTACH_W = 30;
const ROPE_WAVE_ATTACH_TAU = 0.06;
const ROPE_WAVE_AMP = 0.22;

export interface RopeHost {
  scene: THREE.Scene;
  ropeMesh: THREE.Mesh | null;
  rendered: THREE.Vector3;
  ropeTo: THREE.Vector3 | null;
  ropeLen: number;
  ropeHold: boolean;
  ropeRecall: boolean;
  ropeMax: number;
  /** Seconds since launch - drives the unfurl wave decay. */
  ropeAge: number;
  /** Seconds since attach, -1 = not attached - drives the snap wave. */
  ropeAttachT: number;
  readonly ropeFree: THREE.Vector3;
  readonly ropeReelFrom: THREE.Vector3;
  readonly ropeFromPos: THREE.Vector3;
  startRecall(): void;
}

/** Point on the rope at arc param s: straight line + wave offset along
 *  the shared perpendicular axis. */
function ropePoint(host: RopeHost, a: THREE.Vector3, d: THREE.Vector3, s: number, out: THREE.Vector3, amp: number): void {
  out.copy(a).addScaledVector(d, s);
  if (amp <= 0.001) {return;}
  const k = Math.PI * 2 / ROPE_WAVE_LAMBDA;
  let off = 0;
  const la = Math.exp(-host.ropeAge / ROPE_WAVE_LAUNCH_TAU);
  if (la > 0.01) {off += Math.sin(k * s - host.ropeAge * ROPE_WAVE_LAUNCH_W) * la;}
  if (host.ropeAttachT >= 0) {
    const aa = Math.exp(-host.ropeAttachT / ROPE_WAVE_ATTACH_TAU);
    if (aa > 0.01) {off += Math.sin(k * s + host.ropeAttachT * ROPE_WAVE_ATTACH_W) * aa * 1.8;}
  }
  out.addScaledVector(_ropeSide, off * amp);
}

export function drawRope(host: RopeHost, from: THREE.Vector3, camPos?: THREE.Vector3): void {

    host.ropeFromPos.copy(from);
    // `a` is ALWAYS the thrower end - the camera trim and the tautness
    // math both key off it, so swapping ends per state broke the trim.
    const a = from;
    let b: THREE.Vector3 = host.rendered;
    if (host.ropeRecall) {
      b = host.ropeFree;
    } else if (host.ropeHold) {
      b = host.ropeTo!;
      _ropeV.subVectors(b, a);
      const len = _ropeV.length();
      host.ropeMax = Math.max(host.ropeMax, len);
      if (host.ropeLen < 0 || len <= host.ropeLen + 0.02) {host.ropeLen = len;}
      else {
        // Span grew past the taut length (the reeled body overshot the
        // anchor): the line lets go and reels back from the anchor -
        // extending the free end to ropeMax here whipped the tip outward.
        host.startRecall();
        b = host.ropeFree;
      }
    }
    _ropeV.subVectors(b, a);
    const len = _ropeV.length();
    if (!host.ropeMesh) {
      const m = new THREE.InstancedMesh(_ropeGeo, _ropeMat, ROPE_MAX_SEG);
      m.frustumCulled = false; // spans the whole thrower->dart line
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      host.scene.add(m);
      host.ropeMesh = m;
    }
    const mesh = host.ropeMesh as THREE.InstancedMesh;
    if (len < 0.05) {
      mesh.count = 0;
      mesh.visible = false;
      return;
    }
    mesh.visible = true;
    _ropeV.divideScalar(len);
    // Perpendicular axis for the wave - cross(d, up) degenerates on
    // vertical ropes, so fall back along X when the rope is near-vertical.
    _ropeSide.crossVectors(_ropeV, _ropeUp);
    if (_ropeSide.lengthSq() < 1e-4) {_ropeSide.crossVectors(_ropeV, _ropeX);}
    _ropeSide.normalize();
    // Amplitude scales with span so a 5m toss ripples as hard as a 40m shot.
    const amp = ROPE_WAVE_AMP * Math.min(1, len / 25);
    const n = Math.min(ROPE_MAX_SEG, Math.max(4, Math.ceil(len / ROPE_SEG_LEN)));
    mesh.count = n;
    const seg = len / n;
    for (let i = 0; i < n; i += 1) {
      ropePoint(host, a, _ropeV, i * seg, _ropePA, amp);
      ropePoint(host, a, _ropeV, (i + 1) * seg, _ropePB, amp);
      _ropeDir.subVectors(_ropePB, _ropePA);
      const sl = _ropeDir.length();
      _ropeMid.addVectors(_ropePA, _ropePB).multiplyScalar(0.5);
      if (sl < 1e-4 || (camPos && _ropeMid.distanceToSquared(camPos) < ROPE_CAM_R * ROPE_CAM_R)) {
        mesh.setMatrixAt(i, _ropeZero);
        continue;
      }
      _ropeDir.divideScalar(sl);
      _ropeQ.setFromUnitVectors(_ropeUp, _ropeDir);
      _ropeScl.set(1, sl, 1);
      _ropeM4.compose(_ropeMid, _ropeQ, _ropeScl);
      mesh.setMatrixAt(i, _ropeM4);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
