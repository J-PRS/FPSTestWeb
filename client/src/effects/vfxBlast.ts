// Explosion blast/implode particle layers. Owns burst shape semantics,
// spec-keyed pooling, staggered emission, and storm admission for explosion VFX.
import * as THREE from 'three';
import {
  ParticleSystem, RenderMode,
  IntervalValue, ConstantValue, ConstantColor,
  GravityForce, ColorOverLife, Gradient, SizeOverLife,
  RandomColorBetweenGradient, RotationOverLife,
  Vector3 as QV3, Vector4 as QV4,
} from 'three.quarks';
import {
  vfxPressure, vfxReady, noteBurstAdmission,
  live, takeSystem, activateSystem,
  queueIfCold, buildQueue,
} from './vfxRuntime.js';
import { impactMat, normalMat, FnValue, type BlastParticle } from './vfxQuarks.js';

const _upQ = new QV3(0, 1, 0);
const _qc = (c?: number[]): string => c === undefined ? '' : c.map((v): number => Math.round(v * 20) / 20).join('-');
const _q = (v?: number, step = 0.05): number | "" => v === undefined ? '' : Math.round(v / step) * step;

let stormSkips = 0;
export function blastStormSkips(): number { return stormSkips; }

// ---- Explosion blast layers ----

// Grow-in over the first 12% then linear shrink - the shape the old
// pooled particles used (t<0.12 ? t/0.12 : 1-t).
const GROW_SHRINK = new FnValue((t): number => (t < 0.12 ? t / 0.12 : 1 - t));

/** Direction distribution the old spawnBurst loop used: elv drawn from
 *  [rand-elvBase)*elvSpan, uniform azimuth, plus a flat vy lift - or a
 *  flat horizontal disc for `planar` layers. Owns velocity fully, so
 *  the system-level startSpeed is just the speed roll. */
class BlastEmitter {
  readonly type = 'blast';
  constructor(private elvBase: number, private elvSpan: number,
              private planar: boolean, private vy: number,
              private dir?: THREE.Vector3, private spread?: number) {
    if (dir) {this.liveDir.copy(dir);}
  }
  update(): void { return; }
  // Pooled systems keep their constructed emitter - the launch dir is the
  // only per-shot value a forward-cone burst needs swapped on reuse.
  private liveDir = new THREE.Vector3();
  setDir(d?: THREE.Vector3): void { if (d) {this.liveDir.copy(d);} }
  initialize(p: BlastParticle): void {
    const ang = Math.random() * Math.PI * 2;
    p.position.set((Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.5);
    if (this.dir) {
      // Forward cone: dir jittered by `spread` - reads as streaks along a
      // launch direction rather than an omnidirectional puff.
      _eVel.copy(this.liveDir)
        .addScaledVector(_eRand.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(), this.spread!)
        .normalize()
        .multiplyScalar(p.startSpeed);
      p.velocity.set(_eVel.x, _eVel.y, _eVel.z);
      return;
    }
    if (this.planar) {
      p.velocity.set(Math.sin(ang) + (Math.random() - 0.5), 0, Math.cos(ang) + (Math.random() - 0.5))
        .multiplyScalar(p.startSpeed);
      p.velocity.y += this.vy + Math.random() * 4;
    } else {
      const elv = (Math.random() - this.elvBase) * this.elvSpan;
      const c = Math.cos(elv);
      p.velocity.set(c * Math.sin(ang), Math.sin(elv), c * Math.cos(ang))
        .multiplyScalar(p.startSpeed);
      p.velocity.y += this.vy;
    }
  }
  toJSON(): { type: string } { return { type: this.type }; }
  clone(): BlastEmitter { return new BlastEmitter(this.elvBase, this.elvSpan, this.planar, this.vy, this.dir, this.spread); }
}
const _eRand = new THREE.Vector3();
const _eVel = new THREE.Vector3();

// Spec-keyed burst pool: explosions repeat the same few layer configs,
// so systems restart instead of rebuilding ~30 behavior objects per hit.
// The dir vector can't go in the key - it varies per shot - so the
// emitter is stored alongside and its liveDir re-seeded on take.
const shapeOf = new WeakMap<ParticleSystem, BlastEmitter>();

// Spec-quantizers hoisted out of burstKey - they're recreated per call otherwise.



function burstKey(kind: string, spec: BlastSpec | ImplodeSpec, additive: boolean): string {
  const s = spec as BlastSpec & ImplodeSpec;
  // Specs arrive with per-shot micro-variance (counts scaled by blast
  // radius, tints recomputed per weapon energy) - unquantized floats would
  // give every call a distinct key and the pool would never hit. Rounding
  // buckets specs whose visual difference is below perception anyway.
  const q = _q, qc = _qc;
  // count/gVar excluded: they scale per-shot (blast radius, heat value) and
  // a reused system's baked emission count is already pressure-scaled -
  // the drift is invisible, and keying on them empties the pool.
  return [kind, additive, q(s.spdMin), q(s.spdMax), q(s.vy),
    q(s.lifeMin), q(s.lifeMax), q(s.sizeMin), q(s.sizeMax), q(s.gravity),
    qc(s.c1), qc(s.c2), q(s.opacity), q(s.elvBase), q(s.elvSpan), s.planar,
    s.stretched, q(s.stretchLen), q(s.spin), q(s.stagger, 0.1),
    Boolean(s.dir), q(s.spread), q(s.rMin), q(s.rMax), q(s.swirl)].join(',');
}

/** Inward shell emitter for implosions: spawn on a sphere shell at
 *  rMin..rMax, velocity aimed at the emitter origin plus a tangential
 *  swirl term (the old spiral read). Speed still rolls via startSpeed. */
class ImplodeEmitter {
  readonly type = 'implode';
  constructor(private rMin: number, private rMax: number, private swirl: number) { }
  update(): void { return; }
  initialize(p: BlastParticle): void {
    const elv = (Math.random() - 0.5) * Math.PI;
    const ang = Math.random() * Math.PI * 2;
    const c = Math.cos(elv);
    const dx = c * Math.sin(ang), dy = Math.sin(elv), dz = c * Math.cos(ang);
    const r = this.rMin + Math.random() * (this.rMax - this.rMin);
    p.position.set(dx * r, dy * r, dz * r);
    // Inward at startSpeed; swirl = fixed tangential add (not scaled by
    // startSpeed or it spins proportionally faster).
    p.velocity.set(-dx * p.startSpeed, -dy * p.startSpeed, -dz * p.startSpeed);
    // tangent perp radius: rotate dir 90° about Y for an azimuthal swirl
    const tx = -dz, tz = dx;
    p.velocity.set(
      p.velocity.x + tx * this.swirl,
      p.velocity.y,
      p.velocity.z + tz * this.swirl);
  }
  toJSON(): { type: string } { return { type: this.type }; }
  clone(): ImplodeEmitter { return new ImplodeEmitter(this.rMin, this.rMax, this.swirl); }
}

export interface ImplodeSpec {
  count: number;
  rMin: number; rMax: number;    // spawn shell radii
  spdMin: number; spdMax: number;
  swirl?: number;                // tangential speed add (spiral read)
  lifeMin: number; lifeMax: number;
  sizeMin: number; sizeMax: number;
  c1: [number, number, number]; c2: [number, number, number];
  opacity: number;
  gravity?: number;
  spin?: number;
  stagger?: number;
  stretched?: boolean;                  // velocity-aligned quads - streaks rushing INWARD
  stretchLen?: number;
}

function spawnImplodeBurst(pos: THREE.Vector3, spec: ImplodeSpec, additive: boolean): void {
  if (!vfxReady()) {return;}
  const w = spec.stagger ?? 0;
  const pressure = vfxPressure();
  // System-count storm LOD: even a one-particle system pays behaviors,
  // cohort iteration and scene attach. In a mass-impact wave keep the
  // additive heart of the effect and admit only a fraction of the
  // non-additive debris/smoke layers.
  if (!additive && pressure < 1 && Math.random() > pressure) {stormSkips += 1; return;}
  const count = Math.max(1, Math.round(spec.count * pressure));
  noteBurstAdmission(count);
  const bursts = blastBursts(count, w);
  const ps = takeSystem(burstKey('implode', spec, additive), (): ParticleSystem => new ParticleSystem({
    duration: spec.lifeMax + w + 0.05,
    looping: false,
    startLife: new IntervalValue(spec.lifeMin, spec.lifeMax),
    startSpeed: new IntervalValue(spec.spdMin, spec.spdMax),
    startSize: new IntervalValue(spec.sizeMin, spec.sizeMax),
    startColor: new ConstantColor(new QV4(1, 1, 1, 1)),
    startRotation: new IntervalValue(0, Math.PI * 2),
    emissionOverTime: new ConstantValue(0),
    emissionBursts: bursts,
    shape: new ImplodeEmitter(spec.rMin, spec.rMax, spec.swirl ?? 0),
    material: additive ? impactMat() : normalMat(),
    renderMode: spec.stretched ? RenderMode.StretchedBillBoard : RenderMode.BillBoard,
    speedFactor: spec.stretched ? 0.12 : undefined,
    startLength: spec.stretched ? new ConstantValue(spec.stretchLen ?? 8) : undefined,
    worldSpace: true,
    behaviors: [
      ...(spec.gravity ? [new GravityForce(_upQ, spec.gravity)] : []),
      new ColorOverLife(new Gradient(
        [[new QV3(...spec.c1), 0], [new QV3(...spec.c2), 1]],
        [[spec.opacity, 0], [0, 1]])),
      new SizeOverLife(GROW_SHRINK),
      ...((spec.stretched || additive) ? [] : [new RotationOverLife(new IntervalValue(-(spec.spin ?? 1), spec.spin ?? 1))]),
    ],
  }));
  ps.emissionBursts = bursts;
  activateSystem(ps, pos);
  live.add(ps);
}



/** Lifesteal - the melee-heal payoff: blood-red wisps converging into
 *  the killer's chest. Additive so it glows; reads the same imploding
 *  "life pulled in" on a remote body and in the local player's own face. */
export function lifestealBurst(pos: THREE.Vector3): void {
  implodeBurst(pos, {
    count: 22, rMin: 0.4, rMax: 2.6,
    spdMin: 9, spdMax: 15, swirl: 2.5,
    lifeMin: 0.22, lifeMax: 0.42,
    sizeMin: 0.22, sizeMax: 0.45,
    c1: [1, 0.18, 0.12], c2: [0.45, 0.02, 0.06],
    opacity: 0.9, stagger: 0.05,
  }, true);
}

/** Inward variant of blastBurst - same batching, shell -> center. */
export function implodeBurst(pos: THREE.Vector3, spec: ImplodeSpec, additive: boolean): void {
  if (queueIfCold(burstKey('implode', spec, additive))) {
    const p = pos.clone();
    buildQueue.push((): void => spawnImplodeBurst(p, spec, additive));
    return;
  }
  spawnImplodeBurst(pos, spec, additive);
}

/** Staggered emission: 60% at t=0 (the hit still snaps), 25%/15% trailing
 *  across the window so a layer breathes instead of popping in one frame. */
function blastBursts(count: number, w: number) {
  if (w <= 0) {return [{ time: 0, count: new ConstantValue(count), cycle: 0, interval: 0.01, probability: 1 }];}
  return [[0, Math.ceil(count * 0.6)], [w * 0.45, Math.ceil(count * 0.25)], [w, Math.floor(count * 0.15)]]
    .filter((b): boolean => b[1] > 0)
    .map(([time, c]) => ({ time, count: new ConstantValue(c), cycle: 0, interval: 0.01, probability: 1 }));
}



export interface BlastSpec {
  count: number;
  elvBase?: number; elvSpan?: number;   // non-planar elevation distribution
  planar?: boolean;                     // flat horizontal sheet
  dir?: THREE.Vector3;                  // forward-cone mode (launch streaks)
  spread?: number;                      // cone jitter magnitude for dir mode
  spdMin: number; spdMax: number; vy: number;
  lifeMin: number; lifeMax: number;
  sizeMin: number; sizeMax: number;
  gravity: number;
  c1: [number, number, number]; c2: [number, number, number];
  opacity: number;
  gVar?: number;                        // per-particle green-channel spread
  stretched?: boolean;                  // velocity-stretched quads (spike rays)
  stretchLen?: number;                  // startLength multiplier for stretched
  /** Emission stagger window (s): splits `count` across 3 bursts over the
   *  window so a layer breathes instead of popping in one frame - the
   *  "low-FPS flipbook" tell is everything spawning at t=0. */
  stagger?: number;
  /** Billboard spin ±rad/s - rotating smoke/debris is the modern read;
   *  irrelevant on stretched quads (velocity-aligned) and symmetric glow. */
  spin?: number;
}

/** One explosion particle layer as a single batched quarks burst - the
 *  replacement for spawnBurst's per-particle pooled meshes/sprites.
 *  `kind: 'glow'` = additive, 'smoke'/'solid' = normal blend. */
/** gVar spreads the green channel per-particle - organic fire variance. */
function blastColorGen(spec: BlastSpec): Gradient | RandomColorBetweenGradient {
  const g1 = new Gradient([[new QV3(...spec.c1), 0], [new QV3(...spec.c2), 1]],
    [[spec.opacity, 0], [0, 1]]);
  return spec.gVar
    ? new RandomColorBetweenGradient(g1, new Gradient(
        [[new QV3(spec.c1[0], spec.c1[1] + spec.gVar, spec.c1[2]), 0],
         [new QV3(...spec.c2), 1]], [[spec.opacity, 0], [0, 1]]))
    : g1;
}

function spawnBlastBurst(pos: THREE.Vector3, spec: BlastSpec,
    additive: boolean): void {
  if (!vfxReady()) {return;}
  const {lifeMax} = spec;
  const w = spec.stagger ?? 0;
  // Particle-pressure LOD: counts thin as global live particles climb,
  // so a mass-explosion pileup doesn't turn into 30k CPU-simmed quads.
  // System admission matters just as much: at the floor every layer is
  // still a live behavior graph even when it emits one particle.
  const pressure = vfxPressure();
  if (!additive && pressure < 1 && Math.random() > pressure) {stormSkips += 1; return;}
  const colorGen = blastColorGen(spec);
  const count = Math.max(1, Math.round(spec.count * pressure));
  noteBurstAdmission(count);
  const bursts = blastBursts(count, w);
  const em = new BlastEmitter(spec.elvBase ?? 0.5, spec.elvSpan ?? Math.PI, Boolean(spec.planar), spec.vy, spec.dir, spec.spread);
  const ps = takeSystem(burstKey('blast', spec, additive), (): ParticleSystem => {
    const sys = new ParticleSystem({
    duration: lifeMax + w + 0.05,
    looping: false,
    startLife: new IntervalValue(spec.lifeMin, lifeMax),
    startSpeed: new IntervalValue(spec.spdMin, spec.spdMax),
    startSize: new IntervalValue(spec.sizeMin, spec.sizeMax),
    startColor: new ConstantColor(new QV4(1, 1, 1, 1)),
    startRotation: new IntervalValue(0, Math.PI * 2),
    emissionOverTime: new ConstantValue(0),
    emissionBursts: bursts,
    shape: em,
    material: additive ? impactMat() : normalMat(),
    renderMode: spec.stretched ? RenderMode.StretchedBillBoard : RenderMode.BillBoard,
    speedFactor: spec.stretched ? 0.12 : undefined,
    startLength: spec.stretched ? new ConstantValue(spec.stretchLen ?? 8) : undefined,
    worldSpace: true,
    behaviors: [
      new GravityForce(_upQ, spec.gravity),
      new ColorOverLife(colorGen),
      new SizeOverLife(GROW_SHRINK),
      // RotationOverLife only for the asymmetric puff - the additive glow
      // sprite is radially symmetric, spinning it is invisible pure cost.
      ...((spec.stretched || additive) ? [] : [new RotationOverLife(new IntervalValue(-(spec.spin ?? 1.2), spec.spin ?? 1.2))]),
    ],
    });
    shapeOf.set(sys, em);
    return sys;
  });
  shapeOf.get(ps)?.setDir(spec.dir);
  ps.emissionBursts = bursts;
  activateSystem(ps, pos);
  live.add(ps);
}



export function blastBurst(pos: THREE.Vector3, spec: BlastSpec,
    additive: boolean): void {
  if (queueIfCold(burstKey('blast', spec, additive))) {
    const p = pos.clone();
    buildQueue.push((): void => spawnBlastBurst(p, spec, additive));
    return;
  }
  spawnBlastBurst(pos, spec, additive);
}
