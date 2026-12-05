import type * as THREE from 'three';
import type { Terrain } from '../world/terrain.js';

const LIFETIME = 5;
const HOLD = 2;            // full intensity for the first 2s, then fades
const PEAK_INTENSITY = 0.5;  // shader: col *= 1 - mask*intensity
const EMBER_LIFE = 0.8;      // seconds the rim glows after impact
const EMBER_PEAK = 0.9;

/**
 * Scorch decal: projected in the terrain fragment shader (see
 * scorchMask/scorchEmberGlow in terrain.ts) - this class only owns the
 * decal's lifetime, animating `intensity` (char mark) and `ember`
 * (brief glowing rim) on its registered slot.
 */
export class ScorchDecal {
  dead = false;
  private entry: { x: number; z: number; r: number; y: number; intensity: number; ember: number } | null = null;
  private terrain!: Terrain;
  private age = 0;

  constructor(_scene: THREE.Scene, terrain: Terrain, pos: THREE.Vector3, radius: number, intensityScale = 1) {
    // See Explosion - hidden-tab spawns die at birth.
    if (typeof document !== 'undefined' && document.hidden) { this.dead = true; return; }
    this.terrain = terrain;
    this.scale = intensityScale;
    this.entry = terrain.addScorch(pos.x, pos.z, radius, pos.y);
    this.entry.ember = EMBER_PEAK * intensityScale;
  }

  private scale = 1;

  update(dt: number): void {
    if (!this.entry) { this.dead = true; return; }
    this.age += dt;
    const t = this.age / LIFETIME;
    if (t >= 1) {
      this.dead = true;
      return;
    }
    const peak = PEAK_INTENSITY * this.scale;
    this.entry.intensity = this.age < HOLD
      ? peak
      : peak * (1 - (this.age - HOLD) / (LIFETIME - HOLD));
    this.entry.ember = EMBER_PEAK * this.scale * Math.max(0, 1 - this.age / EMBER_LIFE);
  }

  dispose(): void {
    if (this.entry) {this.terrain.removeScorch(this.entry);}
  }
}
