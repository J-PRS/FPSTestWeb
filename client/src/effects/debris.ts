import * as THREE from 'three';

import { LIFE_BASE, LIFE_RAND, PLAYER_RADIUS } from '../core/config.js';
import { pickShardGeo, pickShardPrim, shardLaunch, SMOKE_INTERVAL, type DebrisOptions, type DebrisPart } from './debrisShards.js';
import { markProbe } from '../core/fxDiag.js';
import { markLeakPooled } from '../core/leakWatch.js';
import { gibFlow, gibBake, gibDispose } from './gibFlow.js';
import type { Terrain } from '../world/terrain.js';
import { stepShard, greyShard, shrinkLanded } from './debrisStep.js';
import type { BallTrailDots } from './ballTrails.js';

type Vec3Like = { x: number; y: number; z: number };

const _tmpColor = new THREE.Color();
const _tmpMat = new THREE.Matrix4();
const _tmpQ = new THREE.Quaternion();
const _tmpE = new THREE.Euler();
const _tmpP = new THREE.Vector3();
const _tmpS = new THREE.Vector3();
const _zeroM = new THREE.Matrix4().makeScale(0, 0, 0);


export interface Shard {
  /** Set only on the mesh path (real body parts / custom shardGeos - 
   *  unique geometries can't instance). Primitive shards are null here
   *  and live in this.insts instead. */
  mesh: THREE.Mesh | null;
  mat: THREE.MeshLambertMaterial | null;
  /** Instanced slot: which bucket + index, or -1 on the mesh path. */
  inst: number;
  slot: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  rx: number; ry: number; rz: number;
  /** Accumulated tumble angles + flatten/shrink factors - folded into
   *  the instance matrix each step (mesh path mutates mesh directly). */
  ex: number; ey: number; ez: number;
  flatY: number;
  shrink: number;
  sw: number; sh: number; sd: number;
  life: number;
  elapsed: number;
  radius: number;
  landed: boolean;
  landedAt: number;
  cr: number; cg: number; cb: number;
  dead: boolean;
  trailTimer: number;
  smokeTimer: number;
  /** Shared-batch dot trail - a slot per airborne shard; fxPuff-per-
   *  interval used to cost ONE quarks ParticleSystem per emission
   *  (300 shards × 33Hz ≈ 10k live systems - the frame tank). */
  trail?: BallTrailDots;
  brush: boolean;
  goo: boolean;
  /** Geometry borrowed from the dying body - never dispose it. */
  sharedGeo: boolean;
}

// Generic tumbling-shard debris burst. BallDebris/PlayerDebris are just
// different counts/spreads of the same effect.
export class Debris {
  dead = false;
  private shards: Shard[] = [];
  scene: THREE.Scene;
  terrain: Terrain;
  // Ghost shell - the body's own silhouette, burning out over ~0.15s.
  // Masks the pop frame entirely: eye sees the ball flash-bright, expand,
  // and become the shard cloud.
  private ghost: THREE.Mesh | null = null;
  private ghostMat: THREE.MeshBasicMaterial | null = null;
  private ghostT = 0;
  private static readonly GHOST_LIFE = 0.15;
  private static readonly GHOST_GROW = 1.6;
  private static ghostPool: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }[] = [];
  private static readonly GHOST_POOL_KEEP = 16;

  readonly ox: number; readonly oy: number; readonly oz: number;

  constructor(
    scene: THREE.Scene, terrain: Terrain,
    pos: Vec3Like,
    color: THREE.Color, opts: DebrisOptions
  ) {
    gibFlow.spawned += 1; // base ctor counts every debris instance - ball/player alike
    const { x: px, y: py, z: pz } = pos;
    this.scene   = scene;
    this.terrain = terrain;
    this.ox = px; this.oy = py; this.oz = pz;

    // Kill events keep arriving at wire speed while the tab is hidden,
    // but fxTick runs at ~1fps - spawned shards would stack into a sky
    // full of debris that only ages out after alt-tab. Explosions,
    // splats and scorches already self-abort on hidden; debris joins.
    if (typeof document !== 'undefined' && document.hidden) {
      // `parts` are owned fresh geometry (unlike borrowed shardGeos): the
      // caller bakes them before constructing us, so aborting here still
      // has to close them or a hidden-tab kill strands every body part.
      for (const part of opts.parts ?? []) {
        gibDispose(part.geo.uuid);
        part.geo.dispose();
      }
      this.dead = true;
      return;
    }

    if (opts.shellRadius) {this.allocGhost(scene, opts.shellRadius, color, px, py, pz);}

    this.onDropletLand = opts.onDropletLand;
    this.paintBudget = opts.paintBudget ?? 0;
    this.smoke = Boolean(opts.smoke);

    // Exception-safe: a degenerate part geo throwing mid-spawn strands
    // the already-spawned shards in the scene forever (the ctor never
    // completes, so the debris never lands in the update list) - leaking
    // their geometries and freezing them visually. Clean up what was
    // built, then rethrow so the caller's catch still logs the failure.
    try {
      this.spawnShards(px, py, pz, color, opts);
    } catch (error) {
      for (const s of this.shards) {if (!s.dead) {this.removeShard(s);}}
      this.drainInsts();
      if (this.ghost) {
        this.scene.remove(this.ghost);
        gibDispose(this.ghost.geometry.uuid);
        this.ghost.geometry.dispose();
        this.ghostMat?.dispose();
        this.ghost = null; this.ghostMat = null;
      }
      throw error;
    }
  }

  onDropletLand?: (x: number, z: number, dropletR: number, dx: number, dz: number) => void;
  paintBudget = 0;
  smoke = false; // debrisStep reads this per shard step

  /** A goo droplet's first touchdown - paint a stain where it landed.
   *  The damped horizontal velocity still points along travel, so the
   *  stain can smear the way the droplet was going. */
  paintShard(s: Shard): void {
    if (!this.onDropletLand || this.paintBudget <= 0) {return;}
this.paintBudget -= 1;
    this.onDropletLand(s.x, s.z, s.radius, s.vx, s.vz);
  }

  /** Icosahedron detail 0 matches the ball's faceted silhouette.
   *  Mesh+mat pooled (geometry is radius-dependent → rebuilt each use). */
  private allocGhost(scene: THREE.Scene, shellRadius: number, color: THREE.Color, px: number, py: number, pz: number): void {
    const pooled = Debris.ghostPool.pop();
    this.ghostMat = pooled ? pooled.mat : new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.ghostMat.color.setRGB(Math.min(1, color.r + 0.6), Math.min(1, color.g + 0.6), Math.min(1, color.b + 0.6));
    this.ghostMat.opacity = 0.95;
    this.ghost = pooled ? pooled.mesh : new THREE.Mesh();
    markLeakPooled(this.ghost, false);
    markProbe(this.ghost, { kind: 'fxMesh', label: 'debrisGhost' });
    this.ghost.geometry = new THREE.IcosahedronGeometry(shellRadius, 0);
    gibBake(this.ghost.geometry.uuid, 'debrisGhost');
    if (this.ghost.material !== this.ghostMat) {this.ghost.material = this.ghostMat;}
    this.ghost.scale.setScalar(1);
    this.ghost.position.set(px, py, pz);
    scene.add(this.ghost);
  }

  private spawnShards(px: number, py: number, pz: number, color: THREE.Color, opts: DebrisOptions): void {
    const count = opts.parts?.length ?? opts.count;
    this.instanced = !opts.parts?.length && !opts.shardGeos?.length;
    this.instCap = count;
    for (let i = 0; i < count; i += 1) {
      this.spawnShard(opts.parts?.[i], opts, px, py, pz, color);
    }
  }

  // Primitive shards ride one InstancedMesh per shape family - a 14-shard
  // ball kill was 14 draw calls + 14 material writes; now it's ≤1 call.
  // Real body parts and caller-supplied shardGeos keep the mesh path
  // (unique geometries can't share a bucket).
  private instanced = false;
  private insts: { mesh: THREE.InstancedMesh; free: number[] }[] = [];
  private static primGeos = [
    new THREE.TetrahedronGeometry(1, 0),
    new THREE.DodecahedronGeometry(1, 0),
    new THREE.IcosahedronGeometry(1, 0),
    new THREE.CylinderGeometry(1, 1, 1, 3),  // brush twig - tapered via x/z scale
    new THREE.IcosahedronGeometry(1, 0),     // goo glob - faceted tissue chunk, not a marble
  ];
  private static primMat = new THREE.MeshLambertMaterial();
  private instCap = 32;
  // Kill bursts used to build+dispose up to 5 InstancedMesh per death - 
  // a 9-11ms spike under throttle. Buckets pool like shardPool above:
  // capacity persists, count/free reset between Debris instances.
  private static instPool: Map<number, THREE.InstancedMesh[]> = new Map();
  private static readonly INST_POOL_KEEP = 8;

  /** Bucket capacity is fixed at InstancedMesh construction - a bucket
   *  pooled by a 14-shard kill would silently drop slots 15+ for a
   *  20-shard one (out-of-bounds typed-array writes are no-ops), so
   *  pooled buckets that can't fit `cap` go back and a fresh one is
   *  built instead. */
  private static instBucketFor(prim: number, cap: number): THREE.InstancedMesh {
    const pool = Debris.instPool.get(prim);
    if (pool) {
      for (let i = pool.length - 1; i >= 0; i -= 1) {
        if (pool[i]!.instanceMatrix.count >= cap) {
          const pooledMesh = pool.splice(i, 1)[0]!;
          markLeakPooled(pooledMesh, false);
          return pooledMesh;
        }
      }
    }
    return new THREE.InstancedMesh(Debris.primGeos[prim]!, Debris.primMat, cap);
  }

  private instAlloc(prim: number): { inst: number; slot: number } {
    let b = this.insts[prim];
    if (!b) {
      const mesh = Debris.instBucketFor(prim, this.instCap);
      mesh.matrixWorldAutoUpdate = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = false;
      mesh.frustumCulled = false; // shards scatter; unit-geo bounds don't cover instances
      markProbe(mesh, { kind: 'fxMesh', label: `debrisInst:prim${prim}` });
      mesh.count = 0;
      this.insts[prim] = { mesh, free: [] };
      b = this.insts[prim];
      this.scene.add(mesh);
    }
    const slot = b.free.length > 0 ? b.free.pop()! : ((b.mesh.count += 1) - 1);
    return { inst: prim, slot };
  }

  private allocShard(prim: number, part: DebrisPart | undefined, opts: DebrisOptions,
      s: { sw: number; sh: number; sd: number; cr: number; cg: number; cb: number;
           x: number; y: number; z: number; sharedGeo: boolean }) {
    const { sw, sh, sd, cr, cg, cb } = s;
    if (this.instanced) {
      const a = this.instAlloc(prim);
      const m = this.insts[a.inst]!.mesh;
      m.setColorAt(a.slot, _tmpColor.setRGB(cr, cg, cb));
      if (m.instanceColor) {m.instanceColor.needsUpdate = true;}
      let kindRadius = Math.max(sw, sh, sd);
      if (opts.kind === 'goo') {kindRadius = 0.06;}
      else if (opts.kind === 'brush') {kindRadius = 0.08;}
      return { mesh: null, mat: null, inst: a.inst, slot: a.slot, radius: kindRadius };
    }
    const geo = pickShardGeo(part, opts, sw, sh, sd);
    const am = this.allocShardMesh(geo, cr, cg, cb);
    am.mesh.position.set(s.x, s.y, s.z);
    am.mesh.castShadow = false;
    this.scene.add(am.mesh);
    let radius = Math.max(sw, sh, sd);
    if (part) {radius = (geo.boundingSphere?.radius ?? 0.3) * 0.35;}
    else if (s.sharedGeo) {radius = (geo.boundingSphere?.radius ?? 0.3) * 0.5;}
    return { mesh: am.mesh, mat: am.mat, inst: -1, slot: -1, radius };
  }

  private spawnShard(part: DebrisPart | undefined, opts: DebrisOptions,
      px: number, py: number, pz: number, color: THREE.Color): void {
    let sw = 0.25 + Math.random() * 0.55;
    let sh = 0.18 + Math.random() * 0.45;
    let sd = 0.2 + Math.random() * 0.5;
    // Unit-primitive scale: brush twigs are thin rods, goo is droplets - 
    // same dims the old per-shard geometries baked in.
    const prim = this.instanced ? pickShardPrim(opts) : -1;
    if (prim === 3) {[sw, sh, sd] = [0.011, 0.2 + Math.random() * 0.35, 0.011];}
    // Goo globs stay lumpy - unequal axes tumble as tissue chunks,
    // a sphere reads as a marble.
    else if (prim === 4) {[sw, sh, sd] = [0.04 + Math.random() * 0.09, 0.03 + Math.random() * 0.05, 0.04 + Math.random() * 0.09];}

    const v   = 0.75 + Math.random() * 0.25;
    const cr  = color.r * v;
    const cg  = color.g * v;
    const cb  = color.b * v;
    const sharedGeo = Boolean(opts.shardGeos?.length);
    const tumble = 4 + Math.random() * 8;

    const { o, vel } = shardLaunch(part, opts, px, py, pz);
    const a = this.allocShard(prim, part, opts,
      { sw, sh, sd, cr, cg, cb, x: px + o.x, y: py + o.y, z: pz + o.z, sharedGeo });

    this.shards.push({
      mesh: a.mesh, mat: a.mat, inst: a.inst, slot: a.slot,
      x: px + o.x, y: py + o.y, z: pz + o.z,
      vx: vel.x, vy: vel.y, vz: vel.z,
      rx: (Math.random() - 0.5) * 2 * tumble,
      ry: (Math.random() - 0.5) * 2 * tumble,
      rz: (Math.random() - 0.5) * 2 * tumble,
      ex: 0, ey: 0, ez: 0, flatY: 1, shrink: 1,
      sw, sh, sd,
      life: (opts.kind === 'brush' ? 0.7 : 1) * (LIFE_BASE + Math.random() * LIFE_RAND),
      elapsed: 0,
      radius: a.radius,
      landed: false, landedAt: 0,
      cr, cg, cb, dead: false,
      trailTimer: 0,
      smokeTimer: Math.random() * SMOKE_INTERVAL, // desync the burst's puffs
      brush: opts.kind === 'brush',
      goo: opts.kind === 'goo',
      sharedGeo,
    });
  }

  private shardCursor = 0;

  /** Shard physics, resumable: `deadlineMs` splits a many-shard update
   *  across frames at the cursor instead of letting one debris overdraw
   *  the caller's job budget (a PlayerDebris is ~20 shards ≈ 8ms @6x). */
  update(dt: number, deadlineMs = Infinity): void {
    if (this.ghost && this.ghostMat) {
      this.ghostT += dt;
      const t = Math.min(1, this.ghostT / Debris.GHOST_LIFE);
      this.ghost.scale.setScalar(1 + t * (Debris.GHOST_GROW - 1));
      this.ghostMat.opacity = 0.95 * (1 - t);
      if (t >= 1) {
        this.scene.remove(this.ghost);
        gibDispose(this.ghost.geometry.uuid);
        this.ghost.geometry.dispose();
        if (Debris.ghostPool.length < Debris.GHOST_POOL_KEEP) {markLeakPooled(this.ghost, true); Debris.ghostPool.push({ mesh: this.ghost, mat: this.ghostMat });}
        else {this.ghostMat.dispose();}
        this.ghost = null; this.ghostMat = null;
      }
    }
    let alive = 0;
    const n = this.shards.length;
    const t0 = performance.now();
    for (let k = 0; k < n; k += 1) {
      const s = this.shards[this.shardCursor % n]!;
      this.shardCursor = (this.shardCursor + 1) % n;
      if (s.dead) {continue;}
      s.elapsed += dt;
      if (s.elapsed >= s.life) {
        this.removeShard(s);
        continue;
      }
      if (this.stepShard(s, dt)) {alive += 1;}
      if (performance.now() - t0 > deadlineMs) {break;}
    }
    if (alive === 0 && performance.now() - t0 <= deadlineMs) {this.dead = true;}
  }

  /** Instanced shards have no Mesh - pos/tumble/scale fold into the
   *  slot's matrix; color folds into instanceColor. Called every step. */
  writeShard(s: Shard): void {
    const b = this.insts[s.inst];
    if (!b) {return;}
    _tmpE.set(s.ex, s.ey, s.ez);
    _tmpQ.setFromEuler(_tmpE);
    _tmpP.set(s.x, s.y, s.z);
    const k = s.shrink;
    _tmpS.set(s.sw * k, s.sh * s.flatY * k, s.sd * k);
    _tmpMat.compose(_tmpP, _tmpQ, _tmpS);
    b.mesh.setMatrixAt(s.slot, _tmpMat);
    b.mesh.instanceMatrix.addUpdateRange(s.slot * 16, 16);
    b.mesh.instanceMatrix.needsUpdate = true;
  }

  writeShardColor(s: Shard, r: number, g: number, b: number): void {
    const bk = this.insts[s.inst];
    if (!bk) {return;}
    bk.mesh.setColorAt(s.slot, _tmpColor.setRGB(r, g, b));
    if (bk.mesh.instanceColor) {
      bk.mesh.instanceColor.addUpdateRange(s.slot * 3, 3);
      bk.mesh.instanceColor.needsUpdate = true;
    }
  }

  private stepShard(s: Shard, dt: number): boolean { return stepShard(this, s, dt); }
  private greyShard(s: Shard): void { greyShard(this, s); }
  private shrinkLanded(s: Shard): boolean { return shrinkLanded(this, s); }

  // Shared free-list - shard mesh+material outlive the Debris instance;
  // random geometries are still per-shard and disposed at release.
  // Storage keep-floor, not a usage cap: live shards never touch this.
  private static shardPool: { mesh: THREE.Mesh; mat: THREE.MeshLambertMaterial }[] = [];
  private static readonly SHARD_POOL_KEEP = 64;

  /** Mesh+mat pooled - a kill used to allocate ~20 materials. The
   *  pooled mesh's old random geo was already disposed on release,
   *  so assigning here is safe. */
  private allocShardMesh(geo: THREE.BufferGeometry, cr: number, cg: number, cb: number) {
    const pooled = Debris.shardPool.pop();
    const mesh = pooled ? pooled.mesh : new THREE.Mesh();
    markLeakPooled(mesh, false);
    markProbe(mesh, { kind: 'fxMesh', label: 'debrisShard' });
    const mat = pooled ? pooled.mat : new THREE.MeshLambertMaterial();
    mesh.geometry = geo;
    if (mesh.material !== mat) {mesh.material = mat;}
    mat.color.setRGB(cr, cg, cb);
    mesh.scale.setScalar(1);
    mesh.rotation.set(0, 0, 0);
    return { mesh, mat };
  }

  removeShard(s: Shard): void {
    s.trail?.dispose();
    s.trail = undefined;
    if (s.mesh && s.mat) {
      this.scene.remove(s.mesh);
      if (!s.sharedGeo) {gibDispose(s.mesh.geometry.uuid); s.mesh.geometry.dispose();}
      if (Debris.shardPool.length < Debris.SHARD_POOL_KEEP) {markLeakPooled(s.mesh, true); Debris.shardPool.push({ mesh: s.mesh, mat: s.mat });}
      else {s.mat.dispose();}
    } else {
      const b = this.insts[s.inst];
      if (b) {
        b.mesh.setMatrixAt(s.slot, _zeroM);
        b.mesh.instanceMatrix.addUpdateRange(s.slot * 16, 16);
        b.mesh.instanceMatrix.needsUpdate = true;
        b.free.push(s.slot);
      }
    }
    s.dead = true;
  }

  dispose(): void {
    gibFlow.instanceDisposed += 1;
    if (this.ghost && this.ghostMat) {
      this.scene.remove(this.ghost);
      gibDispose(this.ghost.geometry.uuid);
      this.ghost.geometry.dispose();
      if (Debris.ghostPool.length < Debris.GHOST_POOL_KEEP) {markLeakPooled(this.ghost, true); Debris.ghostPool.push({ mesh: this.ghost, mat: this.ghostMat });}
      else {this.ghostMat.dispose();}
      this.ghost = null; this.ghostMat = null;
    }
    for (const s of this.shards) {
      if (!s.dead) {this.removeShard(s);}
    }
    this.drainInsts();
  }

  private drainInsts(): void {
    for (const b of this.insts) {
      if (!b) {continue;}
      this.scene.remove(b.mesh);
      const i = this.insts.indexOf(b);
      let pool = Debris.instPool.get(i);
      if (!pool) {Debris.instPool.set(i, pool = []);}
      if (pool.length < Debris.INST_POOL_KEEP) {markLeakPooled(b.mesh, true); pool.push(b.mesh);}
      else {b.mesh.dispose();}
    }
    this.insts = [];
  }
}

const BALL_CHUNK_COUNT = 14;

export class BallDebris extends Debris {
  constructor(
    scene: THREE.Scene, terrain: Terrain,
    pos: Vec3Like,
    color: THREE.Color, scale = 1,
    opts?: { bodyRadius?: number; impulseDir?: THREE.Vector3; inheritVel?: THREE.Vector3; kind?: 'rock' | 'brush' | 'goo'; shardGeos?: THREE.BufferGeometry[]; onDropletLand?: (x: number, z: number, dropletR: number, dx: number, dz: number) => void; paintBudget?: number }
  ) {
    const spread = 0.6 * scale;
    super(scene, terrain, pos, color, {
      count: Math.floor(BALL_CHUNK_COUNT * scale),
      spreadX: spread, spreadY: spread, spreadZ: spread,
      shellRadius: opts?.bodyRadius,
      impulseDir: opts?.impulseDir,
      inheritVel: opts?.inheritVel,
      kind: opts?.kind,
      shardGeos: opts?.shardGeos,
      onDropletLand: opts?.onDropletLand,
      paintBudget: opts?.paintBudget,
    });
  }
}

const PLAYER_CHUNK_COUNT = 20; // More chunks for players

export class PlayerDebris extends Debris {
  constructor(
    scene: THREE.Scene, terrain: Terrain,
    pos: Vec3Like,
    color: THREE.Color = new THREE.Color(0x44_44_FF), // Default player blue
    opts?: { impulseDir?: THREE.Vector3; inheritVel?: THREE.Vector3; parts?: { geo: THREE.BufferGeometry; pos: THREE.Vector3 }[]; shardGeos?: THREE.BufferGeometry[]; count?: number; smoke?: boolean; power?: number }
  ) {
    const pw = opts?.power ?? 1;
    // shellRadius lifts this from "box of chunks" to "the body bursts":
    // shards start ON the capsule silhouette and fly along their own
    // normals, impulseDir carries the shot through them, inheritVel keeps
    // the dead skier's momentum - the same trio that sells ball deaths.
    super(scene, terrain, pos, color, {
      count: opts?.count ?? PLAYER_CHUNK_COUNT,
      spreadX: 0.8 * pw, spreadY: Number(pw), spreadZ: 0.8 * pw, // larger/taller spread for players; `power` scales the blast
      shellRadius: PLAYER_RADIUS,
      impulseDir: opts?.impulseDir,
      inheritVel: opts?.inheritVel,
      parts: opts?.parts,
      shardGeos: opts?.shardGeos,
      smoke: opts?.smoke ?? true, // exploded body parts trail smoke wisps
    });
  }
}
