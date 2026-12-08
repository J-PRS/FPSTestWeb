import * as THREE from 'three';
import { GRAVITY } from '../core/config.js';

const _frozenWire = new THREE.Vector3();

/** Frozen-feed ghost step: the victim's client died or hid, so their wire
 *  truth is frozen and the hit server validates hits against exactly that
 *  frozen claim - the render's whole job is to BE there, physics realism
 *  irrelevant. Undoes the frame's gravity, bleeds velocity on every axis,
 *  and glides back to the frozen record with an exponential pull: reads as
 *  the victim settling, never a teleport. (The bleed alone leaves whatever
 *  divergence the pre-stale free-run banked - the 32m in 3s probe - and
 *  shots at that phantom still reject.) */
export function staleGhostStep(vel: THREE.Vector3, p: THREE.Vector3, dt: number, latestPos: (out: THREE.Vector3) => void): void {
  vel.y -= GRAVITY * dt;
  const bleed = Math.max(0, 1 - 4 * dt);
  vel.x *= bleed;
  vel.y *= bleed;
  vel.z *= bleed;
  latestPos(_frozenWire);
  if (_frozenWire.lengthSq() > 0) {
    const pull = 1 - Math.exp(-dt / 0.6);
    p.x += (_frozenWire.x - p.x) * pull;
    p.y += (_frozenWire.y - p.y) * pull;
    p.z += (_frozenWire.z - p.z) * pull;
  }
}
