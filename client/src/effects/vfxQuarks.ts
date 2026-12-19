// Shared quarks adapters and materials. Batching keys on material identity,
// so every glow/puff user must share these instances.
import * as THREE from 'three';
import type { FunctionValueGenerator, GeneratorMemory, FunctionJSON } from 'three.quarks';
import { EMIT_GAIN } from '../core/config.js';
import { getGlowTexture, getPuffTexture } from './glowTexture.js';

let _impactMat: THREE.MeshBasicMaterial | null = null;
let _normalMat: THREE.MeshBasicMaterial | null = null;

export function impactMat(): THREE.MeshBasicMaterial {
  _impactMat ??= new THREE.MeshBasicMaterial({
    map: getGlowTexture(), transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending,
    // HDR-hot tint: particle vertex colors x EMIT_GAIN push every additive
    // emitter (trails, flashes, glow layers) past the bloom threshold.
    color: new THREE.Color(EMIT_GAIN, EMIT_GAIN, EMIT_GAIN),
  });
  return _impactMat;
}

export function normalMat(): THREE.MeshBasicMaterial {
  // Blotchy asymmetric puff - smoke/debris quads need a non-symmetric
  // silhouette or RotationOverLife spins an invisible radial sprite.
  _normalMat ??= new THREE.MeshBasicMaterial({
    map: getPuffTexture(), transparent: true, depthWrite: false,
    blending: THREE.NormalBlending,
  });
  return _normalMat;
}

/** Structural function-value generator: real curves without bezier control points. */
export class FnValue implements FunctionValueGenerator {
  type = 'function' as const;
  constructor(private fn: (t: number) => number) { }
  startGen(): void { return; }
  genValue(_m: GeneratorMemory, t: number): number { return this.fn(t); }
  toJSON(): FunctionJSON { return { type: 'function' } as FunctionJSON; }
  clone(): FnValue { return new FnValue(this.fn); }
}

export interface QVec {
  x: number; y: number; z: number;
  set(x: number, y: number, z: number): QVec;
  multiplyScalar(s: number): QVec;
}
export interface BlastParticle {
  position: QVec;
  velocity: QVec;
  startSpeed: number;
}
