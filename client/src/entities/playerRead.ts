import * as THREE from 'three';
import { isDown } from '../core/keybinds.js';
import type { Player } from './Player.js';

// Key state -> move intent: yaw-projected basis vectors, the polled
// input snapshot the movement step consumes, and the aim ray.

export function getForwardXZ(p: Player): THREE.Vector2 {
    return new THREE.Vector2(Math.sin(p.yaw), Math.cos(p.yaw));
  }
export function getRightXZ(p: Player): THREE.Vector2 {
    return new THREE.Vector2(-Math.cos(p.yaw), Math.sin(p.yaw));
  }

/** AUTO SKI latch: ski is a friction toggle, so holding it only ever
 *  hurts when you want the traction it replaces - steering a stopped
 *  body (skiPushOff covers that anyway) and braking. Hold whenever
 *  airborne or moving; release grounded + no input + nearly stopped so
 *  traction scrubs the last m/s instead of sliding forever. A direction
 *  key opposing the velocity is also a brake intent - drop the latch
 *  immediately (no hysteresis) so traction throws the anchor out.
 *  Hysteresis (engage 4 m/s, release 1.5 m/s) keeps the ski-press
 *  edge - the Jumpstart perk's boost trigger - from flapping at the
 *  threshold. */
const AUTOSKI_ENGAGE_MPS = 4;
const AUTOSKI_BRAKE_MPS = 1.5;
const AUTOSKI_COUNTER_DOT = -0.4; // wish·vel below this = a real reversal, not a strafe trim
function wantAutoSki(p: Player, forward: number, right: number): boolean {
  if (!p.input.autoSki) {return false;}
  const dirLen = Math.hypot(forward, right);
  const hSpeed = p.onGround ? Math.hypot(p.vel.x, p.vel.z) : Infinity;
  if (p.onGround && dirLen > 0 && hSpeed > AUTOSKI_BRAKE_MPS) {
    const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
    const wx = (sy * forward - cy * right) / dirLen, wz = (cy * forward + sy * right) / dirLen;
    if ((wx * p.vel.x + wz * p.vel.z) / hSpeed < AUTOSKI_COUNTER_DOT) {
      p.input.autoSkiOn = false;
      return false;
    }
  }
  if (hSpeed > AUTOSKI_ENGAGE_MPS || dirLen > 0) {p.input.autoSkiOn = true;}
  else if (hSpeed < AUTOSKI_BRAKE_MPS) {p.input.autoSkiOn = false;}
  return p.input.autoSkiOn;
}

/** AUTO JET (same toggle): the sim's ground normal points its XZ part
 *  downslope, so vel·n_xz < 0 = sliding uphill - the one case skiing
 *  can't preserve speed. Engage the jet while climbing past ~2 m/s of
 *  into-slope speed, only while touching terrain (incl. the 0.256s
 *  groundGraceT window - liftoff drops the latch a beat later, so it
 *  can't burn the tank in free air); releases on flat/downhill/stop.
 *  Energy stays the real budget - empty tank just means no thrust. */
const AUTOJET_CLIMB_MPS = 2;
const AUTOJET_RELEASE_MPS = 0.5;
function wantAutoJet(p: Player): void {
  const n = p.movement.groundNormal;
  const climb = p.input.autoSki && p.movement.groundContact && hSpeedOf(p) > AUTOSKI_BRAKE_MPS
    ? -(p.vel.x * n.x + p.vel.z * n.z)
    : 0;
  if (climb > AUTOJET_CLIMB_MPS) {p.input.autoJetOn = true;}
  else if (climb < AUTOJET_RELEASE_MPS) {p.input.autoJetOn = false;}
}

function hSpeedOf(p: Player): number { return Math.hypot(p.vel.x, p.vel.z); }

export function getInputState(p: Player): { forward: number; right: number; jumpPressed: boolean; jumpHeld: boolean; skiHeld: boolean; firePressed: boolean; jetHeld: boolean; beltHeld: boolean } {
    const {keys} = p.input;
    let forward = 0, right = 0;
    if (isDown(keys, 'forward') || keys['ArrowUp'])    {forward += 1;}
    if (isDown(keys, 'back') || keys['ArrowDown'])     {forward -= 1;}
    if (isDown(keys, 'left') || keys['ArrowLeft'])     {right -= 1;}
    if (isDown(keys, 'right') || keys['ArrowRight'])   {right += 1;}

    const mlen = Math.hypot(forward, right);
    if (mlen > 0) { forward /= mlen; right /= mlen; }
    wantAutoJet(p); // latch only - jetHeld consumers OR autoJetOn in below

    return {
      forward,
      right,
      jumpPressed: p.input.jumpHeld,
      jumpHeld: p.input.jumpHeld,
      skiHeld: isDown(keys, 'ski') || wantAutoSki(p, forward, right),
      firePressed: p.input.firePending,
      jetHeld: p.input.jetPending || p.input.autoJetOn,
      beltHeld: p.input.beltHeld,
    };
  }

export function readMoveInput(p: Player): { forward: number; right: number; jumpHeld: boolean; skiHeld: boolean; moveX: number; moveZ: number } {
    const fwd = getForwardXZ(p);
    const rgt = getRightXZ(p);
    const {keys} = p.input;

    let forward = 0, right = 0;
    if (isDown(keys, 'forward') || keys['ArrowUp'])    {forward += 1;}
    if (isDown(keys, 'back') || keys['ArrowDown'])     {forward -= 1;}
    if (isDown(keys, 'left') || keys['ArrowLeft'])     {right -= 1;}
    if (isDown(keys, 'right') || keys['ArrowRight'])   {right += 1;}

    // Normalize input
    const mlen = Math.hypot(forward, right);
    if (mlen > 0) { forward /= mlen; right /= mlen; }

    return {
      forward, right,
      jumpHeld: p.input.jumpHeld, // autoHop: held = pressed
      skiHeld: isDown(keys, 'ski') || wantAutoSki(p, forward, right),
      // World-space move dir for jetpack thrust
      moveX: fwd.x * forward + rgt.x * right,
      moveZ: fwd.y * forward + rgt.y * right,
    };
  }

export function getAimDir(p: Player): THREE.Vector3 {
    return new THREE.Vector3(
      Math.cos(p.pitch) * Math.sin(p.yaw),
      Math.sin(p.pitch),
      Math.cos(p.pitch) * Math.cos(p.yaw)
    ).normalize();
  }

