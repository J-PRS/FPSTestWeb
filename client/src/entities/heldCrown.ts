import * as THREE from 'three';
import { BLOOM_LAYER, EMIT_GAIN } from '../core/config.js';
import { decomposeTokens, tokenTier } from '../../../shared/pickups.js';
import { BEAM_ALPHA } from './Nugget.js';
import { metalMat } from './procMetal.js';
import { getGlowTexture } from '../effects/glowTexture.js';
import { GlowBatch } from '../effects/glowBatch.js';
import { acquireBatch, retireBatch, type BatchMap } from '../core/batchPool.js';
import { markProbe } from '../core/fxDiag.js';

// HeldCrown - a headhunt carrier's hoard worn overhead: the same token
// octahedra the field drops, shrunk and orbiting the skull, one mesh per
// decomposed denomination (greedy base-3 keeps 100 held = 6 meshes). A
// short team-tinted beam rides the group so friend/foe still reads at
// distance - the digit badge keeps the exact count, this sells the pile.
//
// Rendering: every crown in the match draws from shared instanced pools
// (shell/core/beam + a glow quad batch) instead of owning meshes - a
// carrier used to cost 4 draws PER COIN (mesh+core+sprite+beam, plus a
// fresh material allocation per coin per rebuild). Now N carriers cost a
// flat handful of draws total; the orbit/tumble/bob motion is unchanged,
// just written into instance matrices. Same contract as remoteGizmo:
// overflow spawns a sibling batch, drained overflow retires.
const RING_R = 0.55;       // orbit radius around the neck column
const SPIN = 0.9;          // rad/s - lazy carousel, not a turbine
const BOB_AMP = 0.08;
const COIN_BEAM_H = 3.2;   // short shaft per coin - the field drops get 16
const MAX_MESHES = 8;      // pathological hoards degrade to biggest coins
const CAP = 64;            // coin slots per batch - one slot spans shell+core+beam

const _coinBeamGeo = new THREE.CylinderGeometry(0.05, 0.09, COIN_BEAM_H, 6, 1, true);
const _shellGeo = new THREE.OctahedronGeometry(0.2, 0);
const _coreGeo = new THREE.OctahedronGeometry(0.11, 0);
const _shellMat = metalMat();
const _coreMat = new THREE.MeshBasicMaterial({ color: 0xFF_FF_FF, fog: false });
const _beamMat = new THREE.MeshBasicMaterial({
  color: 0xFF_FF_FF, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending,
  depthWrite: false, side: THREE.DoubleSide, fog: false, alphaMap: BEAM_ALPHA,
});
const _glowTex = getGlowTexture(32, 0.12, 0.5);
const _zeroM = new THREE.Matrix4().makeScale(0, 0, 0);
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();

interface CrownBatch {
  shell: THREE.InstancedMesh;
  core: THREE.InstancedMesh;
  beam: THREE.InstancedMesh;
  free: number[];
  live: number;
  scene: THREE.Scene;
}

function makeBatch(scene: THREE.Scene): CrownBatch {
  const shell = new THREE.InstancedMesh(_shellGeo, _shellMat, CAP);
  const core = new THREE.InstancedMesh(_coreGeo, _coreMat, CAP);
  const beam = new THREE.InstancedMesh(_coinBeamGeo, _beamMat, CAP);
  for (const m of [shell, core, beam]) {
    m.matrixWorldAutoUpdate = false;
    m.frustumCulled = false; // crowns scatter map-wide
    m.castShadow = false;
    m.count = CAP;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < CAP; i += 1) {m.setMatrixAt(i, _zeroM);}
    m.instanceMatrix.needsUpdate = true;
    m.layers.enable(BLOOM_LAYER);
    scene.add(m);
    markProbe(m, { kind: 'fxMesh', label: 'heldCrown' });
  }
  core.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3).fill(1), 3);
  core.instanceColor.setUsage(THREE.DynamicDrawUsage);
  beam.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3).fill(1), 3);
  beam.instanceColor.setUsage(THREE.DynamicDrawUsage);
  const free: number[] = [];
  for (let i = CAP - 1; i >= 0; i -= 1) {free.push(i);}
  return { shell, core, beam, free, live: 0, scene };
}

const batches: BatchMap<THREE.Scene, CrownBatch> = new Map();
const glows: BatchMap<THREE.Scene, GlowBatch> = new Map();

function glowFor(scene: THREE.Scene): GlowBatch {
  const g = acquireBatch(glows, scene, (s) => {
    const b = new GlowBatch(s, _glowTex);
    b.mesh.layers.enable(BLOOM_LAYER);
    return b;
  }, () => true); // GlowBatch caps internally at CAP 256-ish; one batch is the floor
  return g;
}

interface Coin {
  batch: CrownBatch;
  slot: number;
  glowSlot: number;
  ringA: number;
  ringY: number;
  tierScale: number;
  beamH: number;
  emit: { r: number; g: number; b: number };
}

export class HeldCrown {
  /** Kept for API shape - position tracks the carrier; nothing parents
   *  into it anymore (instances are scene-rooted), but external callers
   *  only ever used follow()/update(). */
  readonly group = new THREE.Group();
  private coins: Coin[] = [];
  private shownHeld = -1;
  private spin = Math.random() * Math.PI * 2;
  private showBeams = true;
  private readonly scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group.visible = false;
    scene.add(this.group);
  }

  /** Feet-space follow - world position under the ring; topY = the
   *  model's capsule height so the crown rides class height. */
  follow(feet: THREE.Vector3, topY: number): void {
    this.group.position.set(feet.x, feet.y + topY + 0.45, feet.z);
  }

  /** The beacon shafts are for OTHER eyes - the local player in third
   *  person reads them as screen-filling pillars. Coins stay, beams off. */
  setBeams(on: boolean): void {
    this.showBeams = on;
    for (const c of this.coins) {
      if (!on) {this.zeroBeam(c);}
    }
  }

  private zeroBeam(c: Coin): void {
    c.batch.beam.setMatrixAt(c.slot, _zeroM);
    c.batch.beam.instanceMatrix.needsUpdate = true;
  }

  private releaseCoin(c: Coin): void {
    for (const m of [c.batch.shell, c.batch.core, c.batch.beam]) {
      m.setMatrixAt(c.slot, _zeroM);
      m.instanceMatrix.needsUpdate = true;
    }
    c.batch.free.push(c.slot);
    c.batch.live -= 1;
    retireBatch(batches, this.scene, c.batch, (b) => b.live === 0, (b) => {
      for (const m of [b.shell, b.core, b.beam]) {
        b.scene.remove(m);
        m.dispose();
      }
    });
    const glow = glows.get(this.scene)?.[0];
    if (glow) {glow.release(c.glowSlot);}
  }

  /** Rebuild the ring when the held value changes. Every coin gets its
   *  own beam in its tier's color - a 54-held shows two purple shafts
   *  orbiting, while the indicator dot keeps the friend/foe read. */
  set(held: number): void {
    this.group.visible = held > 0;
    if (held === this.shownHeld) {return;}
    this.shownHeld = held;
    for (const c of this.coins) {this.releaseCoin(c);}
    this.coins.length = 0;
    if (held <= 0) {return;}
    const vals = decomposeTokens(held).slice(0, MAX_MESHES);
    const glow = glowFor(this.scene);
    for (let i = 0; i < vals.length; i += 1) {
      const tier = tokenTier(vals[i]!);
      const shaft = new THREE.Color(tier.color).lerp(new THREE.Color(0xFF_FF_FF), 0.33);
      const emit = shaft.clone().multiplyScalar(EMIT_GAIN);
      const batch = acquireBatch(batches, this.scene, makeBatch, (b) => b.free.length > 0);
      const slot = batch.free.pop()!;
      batch.live += 1;
      // Per-slot colors once at allocation; matrices stream per frame.
      batch.core.instanceColor!.setXYZ(slot, emit.r, emit.g, emit.b);
      batch.core.instanceColor!.needsUpdate = true;
      batch.beam.instanceColor!.setXYZ(slot, shaft.r, shaft.g, shaft.b);
      batch.beam.instanceColor!.needsUpdate = true;
      const glowSlot = glow.take();
      this.coins.push({
        batch, slot, glowSlot,
        ringA: (i / vals.length) * Math.PI * 2,
        ringY: (i % 2) * 0.16, // two stacked lanes keep coins readable
        tierScale: tier.scale,
        beamH: COIN_BEAM_H * tier.scale,
        emit: { r: emit.r, g: emit.g, b: emit.b },
      });
    }
  }

  update(dt: number): void {
    if (!this.group.visible || this.coins.length === 0) {return;}
    this.spin += dt * SPIN;
    const t = performance.now() / 1000;
    const gp = this.group.position;
    const glow = glows.get(this.scene)?.[0];
    for (const c of this.coins) {
      const a = this.spin + c.ringA;
      const y = c.ringY + Math.sin(t * 2 + c.ringA * 3) * BOB_AMP;
      const cx = gp.x + Math.cos(a) * RING_R;
      const cy = gp.y + y;
      const cz = gp.z + Math.sin(a) * RING_R;
      // Coin tumble: rotation.y = a*2, rotation.x = a - same recipe the
      // loose meshes used, baked into the instance matrix.
      _e.set(a, a * 2, 0);
      _q.setFromEuler(_e);
      _p.set(cx, cy, cz);
      _s.setScalar(c.tierScale);
      _m.compose(_p, _q, _s);
      c.batch.shell.setMatrixAt(c.slot, _m);
      c.batch.core.setMatrixAt(c.slot, _m);
      c.batch.shell.instanceMatrix.needsUpdate = true;
      c.batch.core.instanceMatrix.needsUpdate = true;
      // Beam: upright shaft tracking its coin, x/z unscaled.
      if (this.showBeams) {
        _p.set(cx, cy + c.beamH / 2 + 0.15, cz);
        _q.identity();
        _s.set(1, c.tierScale, 1);
        _m.compose(_p, _q, _s);
        c.batch.beam.setMatrixAt(c.slot, _m);
        c.batch.beam.instanceMatrix.needsUpdate = true;
      }
      glow?.write(c.glowSlot, { x: cx, y: cy, z: cz }, 0.9 * c.tierScale, 0.85, c.emit);
    }
  }

  dispose(): void {
    for (const c of this.coins) {this.releaseCoin(c);}
    this.coins.length = 0;
    this.group.parent?.remove(this.group);
  }
}
