import * as THREE from 'three';
import type { Terrain } from '../world/terrain.js';
import { ExplosionSparks } from './explosionSparks.js';
import { ExplosionLayers } from './explosionLayers.js';
import { SMOKE_CLOAK_S } from '../../../shared/weapons.js';

// CC0 Unity Labs smoke flipbook (8x8 grid of 128px frames), see
// client/public/ATTRIBUTION.txt. One shared source; each cloud clones it.
const SMOKE_SHEET = '/assets/vfx/wispy_smoke_8x8.png';
const SMOKE_GRID = 8;
const SMOKE_FRAMES = SMOKE_GRID * SMOKE_GRID;
let smokeSheet: THREE.Texture | null = null;
// A clone made before the PNG decodes has no image and warns every frame -
// the first blast starts the load, and sprites only spawn once it is ready.
function sheetReady(): boolean {
  return smokeSheet !== null && smokeSheet.image !== undefined;
}
// Start the decode at module load: the first smoke bomb of a session would
// otherwise find the sheet still loading and spawn no puffs at all.
smokeSheet = new THREE.TextureLoader().load(SMOKE_SHEET);
function smokeTexture(): THREE.Texture {
  const t = smokeSheet!.clone();
  t.needsUpdate = true;
  t.repeat.set(1 / SMOKE_GRID, 1 / SMOKE_GRID);
  return t;
}

// Explosion = the blast's identity (pos for bot blast-hearing, age, dead
// flag) + the ctor math that sizes it. The layer recipes live in
// explosionLayers.ts; the batched trail-spark system in explosionSparks.ts.
export class Explosion {
  dead = false;
  private sparks: ExplosionSparks | null = null;
  private layers: ExplosionLayers | null = null;
  private scene!: THREE.Scene;
  private elapsed = 0;
  /** Immobile after construction - the blast's hearing surface for
   *  bot senses (mirrors the server's noise events). */
  readonly pos!: THREE.Vector3;
  get age(): number { return this.elapsed; }
  // Per-weapon energy tint - lerped into glow particles, shock dome and
  // ground ring so a teal plasma bolt doesn't pop orange.
  private readonly tint = new THREE.Color();
  private hasTint = false;
  private smoke = false;
  ttlMs?: number;
  evictable?: boolean;
  private smokeSprites: { sp: THREE.Sprite; tex: THREE.Texture; f: number; life: number; phase: number; origin: THREE.Vector3; drift: THREE.Vector3 }[] = [];
  private smokeBase = 0;


  // sizeScale normalizes blast size to weapon radius (rocket = 1.0):
  // a mortar's 14m blast shouldn't render like a 6m rocket.
  constructor(scene: THREE.Scene, pos: THREE.Vector3, directHit = false, age = 0, ...opts: [terrain?: Terrain, sizeScale?: number, tint?: string | number, vfx?: 'splash' | 'punch' | 'energy' | 'kinetic' | 'concussion' | 'arc' | 'bolt' | 'flak' | 'emp' | 'shellburst' | 'impact' | 'impactTipped' | 'smoke', staticRing?: boolean]) {
    const [terrain, sizeScale = 1, tint, vfx] = opts;
    // pos/scene must always bind - bot senses read .pos for blast
    // hearing even on a dead-at-birth shell.
    this.scene = scene;
    this.pos = pos.clone();
    // Hidden tabs decay ~1 frame/sec - spawning full VFX there stacks
    // hundreds of live particles into the frame you tab back to.
    if (typeof document !== 'undefined' && document.hidden) { this.dead = true; return; }
    if (tint !== undefined) {
      this.tint.set(tint);
      this.hasTint = true;
    }

    // Scale factor based on projectile flight time: 50% at 0s, 100% at 1s (linear, clamped)
    const timeScale = (directHit ? Math.min(0.5 + age * 0.5, 1) : 1) * sizeScale;
    // Multipliers for direct hit enhancement (base 1.8, scaled by time)
    const mult = (directHit ? 1.8 * timeScale : sizeScale);

    if (vfx === 'smoke') {
      // Persistent cover is a churning volume, not an explosion recipe:
      // a fast staggered pop gives it birth weight, then the stream keeps
      // the low disk alive for roughly the cloak duration.
      this.smoke = true;
      // Dies when its last puff fades (tickSmoke); the arena's blast-clock
      // backstop and overdraw cap must not cut a cloud mid-fade.
      this.ttlMs = 30_000;
      this.evictable = false;
      this.spawnSmoke(scene, pos, terrain, sizeScale);
      return;
    }

    this.sparks = new ExplosionSparks(scene);
    this.layers = new ExplosionLayers(scene, this.sparks, this.tint, this.hasTint);
    this.layers.spawn(vfx, pos, mult, directHit, timeScale, { terrain, staticRing: opts[4] });
    this.sparks.finalize();
  }

  /** Pseudo-volume sized to the 10m cloak envelope plus a margin -
   *  wispy smoke is mostly transparent, so the visible edge has to
   *  overshoot the gameplay radius or the cover reads smaller than it
   *  is. Spread is an ellipsoid flattened hard toward the dirt: the
   *  coverage that matters is the ground ring, not a sphere. */
  private spawnSmoke(scene: THREE.Scene, pos: THREE.Vector3, terrain: Terrain | undefined, sizeScale: number): void {
    this.smokeBase = 8.4 * sizeScale;
    const R = 8.4 * sizeScale;
    const centerY = pos.y + 0.6 * sizeScale;
    const floorAt = (x: number, z: number): number => terrain ? terrain.getHeight(x, z) : -Infinity;
    // Many small puffs, not a few huge quads: each has its own size, frame
    // phase and drift, so the cloud reads as a churning volume.
    for (let tries = 0; tries < 200 && this.smokeSprites.length < 18 && sheetReady(); tries += 1) {
      const v = new THREE.Vector3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1);
      if (v.lengthSq() > 1) {continue;}
      const f = 0.45 + Math.random() * 0.55;
      const p = new THREE.Vector3(pos.x + v.x * R, centerY + v.y * R * 0.35, pos.z + v.z * R);
      // Footprint max, not the centre: the camera-facing quad's lower edge
      // can cross a slope the centre sample misses. Eight samples, once.
      // Lift the centre clear of it: the wispy edges are transparent, so
      // the dense middle is what must stay above the dirt.
      const r = this.smokeBase * f, d = r * Math.SQRT1_2;
      const floor = Math.max(floorAt(p.x, p.z), floorAt(p.x + r, p.z), floorAt(p.x - r, p.z), floorAt(p.x, p.z + r), floorAt(p.x, p.z - r),
        floorAt(p.x + d, p.z + d), floorAt(p.x + d, p.z - d), floorAt(p.x - d, p.z + d), floorAt(p.x - d, p.z - d));
      p.y = Math.max(p.y, floor + r * 0.5);
      const tex = smokeTexture();
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0, color: new THREE.Color(1.5, 1.5, 1.5) });
      const sp = new THREE.Sprite(mat);
      sp.position.copy(p);
      sp.rotation.z = Math.random() * Math.PI * 2;
      scene.add(sp);
      // Mostly horizontal churn with a lazy billow - the old 0.4-0.8 m/s
      // rise carried the whole cloud 3-6m up over the cloak window and
      // left the dirt ring bare.
      const drift = new THREE.Vector3((Math.random() - 0.5) * 1.2, 0.1 + Math.random() * 0.25, (Math.random() - 0.5) * 1.2);
      // Staggered lifetimes: puffs dissolve one by one, never in a single frame.
      const life = SMOKE_CLOAK_S + 0.5 + Math.random() * 2.5;
      this.smokeSprites.push({ sp, tex, f, life, phase: Math.floor(Math.random() * SMOKE_FRAMES), origin: p, drift });
    }
  }

  update(dt: number): void {
    this.elapsed += dt;
    if (this.smoke) {this.tickSmoke(); return;}
    const alive = (this.layers?.update(dt) ?? 0) + (this.sparks?.update(dt) ?? 0);
    if (alive === 0) {this.dead = true;}
  }

  /** POOF then linger: each cloud snaps out in ~0.35s (ease-out), then the
   *  flipbook plays once across the cloak window and fades. */
  private tickSmoke(): void {
    const t = this.elapsed;
    const pop = Math.min(1, t / 0.35);
    const grow = 0.35 + 1.65 * (1 - (1 - pop) * (1 - pop));
    const fadeIn = Math.min(1, t / 0.12);
    let alive = false;
    for (const s of this.smokeSprites) {
      if (t < s.life) {alive = true;}
      const fadeOut = Math.max(0, Math.min(1, (s.life - t) / 1.5));
      const frame = Math.min(SMOKE_FRAMES - 1, (Math.floor(t / s.life * SMOKE_FRAMES) + s.phase) % SMOKE_FRAMES);
      const col = frame % SMOKE_GRID, row = Math.floor(frame / SMOKE_GRID);
      s.tex.offset.set(col / SMOKE_GRID, 1 - (row + 1) / SMOKE_GRID);
      s.sp.position.copy(s.origin).addScaledVector(s.drift, t);
      s.sp.scale.setScalar(this.smokeBase * s.f * grow);
      (s.sp.material as THREE.SpriteMaterial).opacity = fadeIn * fadeOut * (0.5 + 0.4 * s.f);
    }
    if (!alive) {this.dead = true; this.removeSmoke();}
  }

  private removeSmoke(): void {
    for (const s of this.smokeSprites) {
      this.scene.remove(s.sp);
      (s.sp.material as THREE.SpriteMaterial).dispose();
      s.tex.dispose();
    }
    this.smokeSprites = [];
  }

  /** Distance-gated tick - far blasts skip the spark buffer writes
   *  nobody can see, but layers still tick: a frozen shock dome/ground
   *  ring parked at spawn opacity reads as a glowing white circle for
   *  the full 6s instead of fading in 0.45s. */
  tickAge(dt: number): void {
    this.elapsed += dt;
    if (this.smoke) {this.tickSmoke(); return;}
    this.layers?.update(dt);
    // Sparks tick too - they're sub-pixel out here, but a blast that
    // crosses the gate mid-flight leaves already-written trail slices
    // parked at full brightness for the 6s sweep. Their life is ≤0.9s,
    // so one update ages them out and collapses the slices - bounded
    // cost either way.
    this.sparks?.update(dt);
    if (this.elapsed > 6) {this.dead = true;}
  }

  dispose(): void {
    this.removeSmoke();
    this.layers?.dispose();
    this.sparks?.dispose();
    this.layers = null;
    this.sparks = null;
  }
}
