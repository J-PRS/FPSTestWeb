// Melee swing slash. There's no arm animation, so the streak IS the
// gesture. Two paths, both ribbons:
//  - local swings re-trace from the live camera EVERY FRAME for their
//    ~0.18s life - the X crossing can't drift off-center or lag at
//    speed, like a viewmodel-attached streak;
//  - remote punches are baked once in world space (someone else's
//    gesture belongs where they threw it).
import * as THREE from 'three';
import { RibbonTrail } from './RibbonTrail.js';
import { LightningBeam } from './lightningBeam.js';
const SWIPE_LIFE = 0.18;

// Drained here - a swipe has no owner entity, so this module-level list
// plays the role DyingRibbons plays for deployable rockets.
const list: RibbonTrail[] = [];

const _side = new THREE.Vector3();
const _up = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _dirW = new THREE.Vector3();
// Callers' camera pos/aim - traceStroke owns _side/_up/_dirW/_pos/_vel,
// so the inputs MUST live in dedicated scratches or the trace clobbers
// the direction mid-call (that bug put the X off-screen entirely).
const _camP = new THREE.Vector3();
const _aim = new THREE.Vector3();
const _UP = new THREE.Vector3(0, 1, 0);

const SWIPE_SAMPLES = 7;
const SWIPE_REACH = 2;
const SWIPE_LEN = 1.9;
const SWIPE_TILT = 0.65;

/** World-space X-slash across `dir` from `origin` - remote players. */
export function swingSwipe(scene: THREE.Scene, origin: THREE.Vector3, dir: THREE.Vector3, color = 0x9F_D8_FF): void {
  for (const tilt of [SWIPE_TILT, -SWIPE_TILT]) {
    const r = RibbonTrail.acquire(scene, { color, width: 0.45, life: SWIPE_LIFE, billboard: true, tag: 'swipe' });
    _side.crossVectors(dir, _UP);
    if (_side.lengthSq() < 1e-4) {_side.set(1, 0, 0);} else {_side.normalize();}
    _up.crossVectors(_side, dir).normalize();
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    _dirW.copy(_side).multiplyScalar(ct).addScaledVector(_up, st);
    for (let i = 0; i < SWIPE_SAMPLES; i += 1) {
      const u = i / (SWIPE_SAMPLES - 1);
      const s = (u - 0.5) * SWIPE_LEN;
      _pos.copy(origin).addScaledVector(dir, SWIPE_REACH).addScaledVector(_dirW, s);
      _vel.copy(_dirW).multiplyScalar(10);
      r.push(_pos, _vel, Math.sin(Math.PI * u)); // blade taper
    }
    r.update(0);
    r.stop();
    list.push(r);
  }
}

// ── Camera-pinned X for the local swing ──────────────────────────────
// Ribbons whose samples are re-written from the live camera each frame - 
// same hot additive streak look as every other trail, but mathematically
// stuck to the crosshair like a viewmodel element.

function traceStroke(r: RibbonTrail, camPos: THREE.Vector3, camDir: THREE.Vector3, tilt: number, lenScale = 1): void {
  _side.crossVectors(camDir, _UP);
  if (_side.lengthSq() < 1e-4) {_side.set(1, 0, 0);} else {_side.normalize();}
  _up.crossVectors(_side, camDir).normalize();
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  // Stroke direction = side axis rotated ±tilt toward up - the mirrored
  // pair crosses at camPos + camDir·REACH, i.e. dead on the crosshair.
  _dirW.copy(_side).multiplyScalar(ct).addScaledVector(_up, st);
  for (let i = 0; i < SWIPE_SAMPLES; i += 1) {
    const u = i / (SWIPE_SAMPLES - 1);          // 0..1 along the stroke
    const s = (u - 0.5) * SWIPE_LEN * lenScale;
    _pos.copy(camPos).addScaledVector(camDir, SWIPE_REACH).addScaledVector(_dirW, s);
    _vel.copy(_dirW).multiplyScalar(10);
    // Blade profile - width pinches to a point at both ends (sin curve),
    // fat in the middle. Without it the strip is a constant-width bar.
    r.push(_pos, _vel, Math.sin(Math.PI * u));
  }
}

interface CamSwipe { r: RibbonTrail; cam: THREE.Camera; tilt: number; t: number }
const camSwipes: CamSwipe[] = [];

export function swingSwipeView(scene: THREE.Scene, cam: THREE.Camera, color = 0x9F_D8_FF): void {
  cam.getWorldPosition(_camP);
  cam.getWorldDirection(_aim);
  for (const tilt of [SWIPE_TILT, -SWIPE_TILT]) {
    const r = RibbonTrail.acquire(scene, { color, width: 0.3, life: SWIPE_LIFE, billboard: true, tag: 'swipe' });
    traceStroke(r, _camP, _aim, tilt);
    r.update(0, cam.position);
    camSwipes.push({ r, cam, tilt, t: SWIPE_LIFE });
  }
}

// ── Single-arc trail for the warhammer ──────────────────────────────
// The hammer smacks sideways - ONE smear along the chop, not the X of
// a sword slash. The stroke leans up-right → down-left so the trail
// reads with the swing's direction instead of fighting it.
export function swingArcView(scene: THREE.Scene, cam: THREE.Camera, color = 0x9F_D8_FF, tilt = SWIPE_TILT, width = 0.42): void {
  cam.getWorldPosition(_camP);
  cam.getWorldDirection(_aim);
  const r = RibbonTrail.acquire(scene, { color, width, life: SWIPE_LIFE, billboard: true, tag: 'swipe' });
  traceStroke(r, _camP, _aim, tilt);
  r.update(0, cam.position);
  camSwipes.push({ r, cam, tilt, t: SWIPE_LIFE });
}

// ── Sword weapon trail (pilot, sword flavor only) ─────────────────────
// The Soulcalibur approach: instead of a hand-tuned smear, record the
// blade's base and tip every frame and rebuild the swept strip from the
// history. The streak IS the edge's path, so it can't drift from the
// swing - and it reverts by deleting this block plus the fire.ts call.
// Self-contained on purpose: RibbonTrail's 0.5m distance-quantized
// commits starve a ~0.5m viewmodel prop (1-2 samples per swing).

const TRAIL_MAX = 14;      // ring depth (~0.23s of samples at 60fps)
const TRAIL_LIFE = 0.3;    // seconds of history kept
const TRAIL_CAPTURE = 0.5; // capture window - covers the whole swing
const TRAIL_FADE = 0.12;   // opacity fade after capture stops
// Blade endpoints in prop-local space: origin sits at the handle
// centre, blade reaches -Z (sword-export contract).
const TRAIL_BASE = new THREE.Vector3(0, 0, -0.1);
const TRAIL_TIP = new THREE.Vector3(0, 0, -0.85);

interface TrailSample { bx: number; by: number; bz: number; tx: number; ty: number; tz: number; t: number }
interface SwordTrail {
  prop: THREE.Object3D;
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  mat: THREE.MeshBasicMaterial;
  samples: TrailSample[];
  age: number;
  fade: number; // -1 while capturing
}
const swordTrails: SwordTrail[] = [];
const _tb = new THREE.Vector3();
const _tt = new THREE.Vector3();

/** Start a blade trail on a melee prop - call at swing press so the
 *  whole arc (windup through follow-through) is captured. */
export function swordTrailStart(prop: THREE.Object3D): boolean {
  // Attach to the prop's own root: the viewmodel renders in its own pass
  // with its own camera, so a world-scene trail projects against the
  // wrong camera and never lines up with the blade.
  let root: THREE.Object3D = prop;
  while (root.parent) {root = root.parent;}
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(TRAIL_MAX * 2 * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  // Max-size index buffer; drawRange trims to the live sample count.
  const idx = new Uint16Array((TRAIL_MAX - 1) * 6);
  for (let i = 0; i < TRAIL_MAX - 1; i += 1) {
    const v = i * 2, o = i * 6;
    idx[o] = v; idx[o + 1] = v + 1; idx[o + 2] = v + 3;
    idx[o + 3] = v; idx[o + 4] = v + 3; idx[o + 5] = v + 2;
  }
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.setDrawRange(0, 0);
  const mat = new THREE.MeshBasicMaterial({
    color: 0x9F_D8_FF, transparent: true, opacity: 0.8,
    blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 999;
  root.add(mesh);
  swordTrails.push({ prop, mesh, geo, mat, samples: [], age: 0, fade: -1 });
  return true;
}

function rebuildTrail(t: SwordTrail): void {
  const n = t.samples.length;
  const attr = t.geo.getAttribute('position') as THREE.BufferAttribute;
  const arr = attr.array as Float32Array;
  for (let i = 0; i < n; i += 1) {
    const s = t.samples[i]!;
    const o = i * 6;
    arr[o] = s.bx; arr[o + 1] = s.by; arr[o + 2] = s.bz;
    arr[o + 3] = s.tx; arr[o + 4] = s.ty; arr[o + 5] = s.tz;
  }
  attr.needsUpdate = true;
  // Indexed geometry: drawRange counts indices, not vertices.
  t.geo.setDrawRange(0, Math.max(0, (n - 1) * 6));
  t.geo.computeBoundingSphere();
}

function drainSwordTrails(dt: number): void {
  for (let i = swordTrails.length - 1; i >= 0; i -= 1) {
    const t = swordTrails[i]!;
    if (t.fade < 0) {
      t.age += dt;
      if (t.prop.visible) {
        _tb.copy(TRAIL_BASE); t.prop.localToWorld(_tb);
        _tt.copy(TRAIL_TIP); t.prop.localToWorld(_tt);
        const s = t.samples;
        s.push({ bx: _tb.x, by: _tb.y, bz: _tb.z, tx: _tt.x, ty: _tt.y, tz: _tt.z, t: t.age });
        if (s.length > TRAIL_MAX) {s.shift();}
        while (s.length > 1 && t.age - s[0]!.t > TRAIL_LIFE) {s.shift();}
        rebuildTrail(t);
      }
      if (t.age >= TRAIL_CAPTURE || !t.prop.visible) {t.fade = TRAIL_FADE;}
      continue;
    }
    t.fade -= dt;
    t.mat.opacity = 0.8 * Math.max(0, t.fade / TRAIL_FADE);
    if (t.fade <= 0) {
      t.mesh.removeFromParent();
      t.geo.dispose();
      t.mat.dispose();
      swordTrails.splice(i, 1);
    }
  }
}

/** Scene-teardown drain - these lists are module-global, so a scene
 *  rebuild mid-swipe would otherwise strand ribbons against the dead
 *  scene's batch (slots held until somebody noticed the frozen X). */
export function disposeSwings(): void {
  for (const s of camSwipes) {s.r.dispose();}
  camSwipes.length = 0;
  for (const r of list) {r.dispose();}
  list.length = 0;
  for (const t of swordTrails) {
    t.mesh.removeFromParent();
    t.geo.dispose();
    t.mat.dispose();
  }
  swordTrails.length = 0;
}

/** Per-frame drain - cam swipes re-trace from their camera until their
 *  life expires, then join the fading list like every other ribbon. */
export function updateSwings(dt: number, camera?: THREE.Camera): void {
  drainSwordTrails(dt);
  const camPos = camera?.position;
  for (let i = camSwipes.length - 1; i >= 0; i -= 1) {
    const s = camSwipes[i]!;
    s.t -= dt;
    // Dead swipes DISPOSE, not stop-and-fade - a stopped ribbon freezes
    // in world space and the player flies into the streak's corpse.
    if (s.t <= 0) { s.r.dispose(); camSwipes.splice(i, 1); continue; }
    // sweepStale can reap the ribbon out from under a paused swipe
    // (death cam, menu) - drop the reference instead of zombie-pushing
    // a pooled slot every frame.
    if (!s.r.alive) { camSwipes.splice(i, 1); continue; }
    s.r.clear();
    s.cam.getWorldPosition(_camP);
    s.cam.getWorldDirection(_aim);
    // The swipe sweeps open then collapses: sin envelope on length - 
    // full span mid-life, pinches to nothing at expiry.
    traceStroke(s.r, _camP, _aim, s.tilt, Math.sin(Math.PI * (1 - s.t / SWIPE_LIFE)));
    s.r.update(dt, camPos);
  }
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const r = list[i]!;
    if (!r.alive) { list.splice(i, 1); continue; }
    r.update(dt, camPos);
    if (r.done) { r.dispose(); list.splice(i, 1); }
  }
}


/** Boot-warm helper: spawn one beam + one swipe at pos so their material
 *  variants compile behind the veil instead of on the first shots of a
 *  fight. Caller renders the frame right after, then disposes the beam. */
export function spawnWarmTransients(scene: THREE.Scene, camera: THREE.Camera, pos: THREE.Vector3): LightningBeam | null {
  let beam: LightningBeam | null;
  try {
    beam = new LightningBeam(scene);
    beam.group.position.copy(pos);
    beam.fire(pos, new THREE.Vector3(pos.x, pos.y, pos.z + 10), camera.position, 3);
    beam.update(0.016);
  } catch { beam = null; }
  try { swingArcView(scene, camera); } catch { /* swipe stays lazy */ }
  return beam;
}
