// Quarks system runtime - batcher ownership, the one-shot free-list,
// distance-pause / starve-reaper bookkeeping, and the dynamic pool
// shrink. Split from vfx.ts: this file is "systems live and die here";
// vfx.ts is "effects are built here". Import the runtime surface below,
// never reach into the maps directly.
import * as THREE from 'three';
import {ParticleSystem, BatchedRenderer} from 'three.quarks';
import type { IParticleSystem } from 'quarks.core';
import { markProbe } from '../core/fxDiag.js';
import { BLOOM_LAYER } from '../core/config.js';
import { onWallClockSweep } from './arena.js';

let batcher: BatchedRenderer | null = null;
let scene: THREE.Scene | null = null;
// Wall-clock birth stamps for the deadline reaper below. The stamps ride
// the live set itself so no spawn call site can forget one: add() stamps,
// delete() unstamps, and pool reuse re-stamps on the next activation.
const liveBorn = new Map<ParticleSystem, number>();
class LiveSet extends Set<ParticleSystem> {
  add(ps: ParticleSystem): this { liveBorn.set(ps, performance.now()); return super.add(ps); }
  delete(ps: ParticleSystem): boolean { liveBorn.delete(ps); return super.delete(ps); }
}
/** One-shots still simming (attached until their last particle dies). */
export const live: Set<ParticleSystem> = new LiveSet();
/** Census counter - a nonzero reap count in a dump means the batcher's
 *  own prune failed to retire a one-shot (wedged pipeline or a stuck
 *  system); the dump names the class instead of the halo. */
export const quarksReap = { overdue: 0 };

/** Wall-clock deadline death for one-shot systems - the last uncovered
 *  transient surface (the 2026-12-14 frozen-halo field conviction). The
 *  batcher prune is tick-driven: ps.time only advances when updateVfx
 *  runs, so a wedged pipeline freezes particles mid-air forever. A
 *  one-shot's visual life is bounded by construction - emission stops at
 *  `duration`, particles outlive it by at most their own life, and the
 *  spawn recipes cap that life inside duration itself (lifeMax + stagger
 *  + margin) - so 2x duration + 3s is a deadline no healthy system can
 *  ever reach. Reaping is teardown, not pooling: a wedged system's sim
 *  state is suspect, so it is hard-disposed rather than recycled. Rides
 *  the arena sweep so the playback gate applies too - a paused demo
 *  frame's particles are content. */
function sweepQuarksDeadlines(): void {
  const now = performance.now();
  for (const ps of live) {
    const born = liveBorn.get(ps);
    if (born === undefined) { liveBorn.set(ps, now); continue; } // adopt-before-reap
    if (now < born + ps.duration * 2000 + 3000) { continue; }
    quarksReap.overdue += 1;
    try { detachSystem(ps); ps.dispose(); } catch { /* teardown best-effort */ }
    live.delete(ps);
  }
}
onWallClockSweep(sweepQuarksDeadlines);

/** Wake/rebase hard reset: nothing visual survives a frozen-tab backlog.
 *  Live one-shots dispose (pool-correct teardown); active shell trails
 *  detach - a still-alive owner re-attaches on its next emit (the starve
 *  reaper's self-healing contract), a dead one never does. Returns the
 *  count for the resync log line. */
export function purgeVfxWorld(): number {
  let n = 0;
  for (const ps of live) {
    try { (ps as ParticleSystem).dispose(); } catch { /* teardown best-effort */ }
    live.delete(ps as ParticleSystem);
    n += 1;
  }
  for (const ps of activeTrailPs) {
    detachSystem(ps as ParticleSystem);
    activeTrailPs.delete(ps as ParticleSystem);
    n += 1;
  }
  return n;
}

export function initVfx(s: THREE.Scene): void {
  if (batcher) {return;}
  scene = s;
  batcher = new BatchedRenderer();
  batcher.layers.enable(BLOOM_LAYER);
  markProbe(batcher, { kind: 'quarks', label: 'quarksBatcher' });
  s.add(batcher);
  patchEmissionDistribution();
}

// three.quarks emits every queued particle AT the emitter's current
// matrix - no interpolation along the traveled segment. The batcher
// ticks at half frame rate, so fast shells (disc/bolt) jump ~2-3m
// per emission tick and deposit discrete clumps instead of a stream:
// the visible "trail resets every few meters". Patch: distribute the
// queued spawns along the segment the emitter traveled since last
// tick. Static emitters are unaffected (zero-length segment = same
// behavior as upstream).
const _emitMatrix = new THREE.Matrix4();

// Spawn `totalSpawn` queued particles spread evenly along the segment the
// emitter traveled since the last emission tick, when the gaps would
// visibly bead the trail. Tightly-packed travel degenerates to upstream
// behavior (one clump at the current matrix).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function spawnDistributed(sys: any, totalSpawn: number, emissionState: any, emitterMatrix: THREE.Matrix4): void {
  const prev = emissionState.previousWorldPos as THREE.Vector3 | undefined;
  if (totalSpawn <= 1 || !prev) {
    sys.spawn(totalSpawn, emissionState, emitterMatrix);
    return;
  }
  const dx = emitterMatrix.elements[12] - prev.x;
  const dy = emitterMatrix.elements[13] - prev.y;
  const dz = emitterMatrix.elements[14] - prev.z;
  const segLenSq = dx * dx + dy * dy + dz * dz;
  if (segLenSq <= 1e-6 || Math.sqrt(segLenSq) / totalSpawn <= 0.05) {
    sys.spawn(totalSpawn, emissionState, emitterMatrix);
    return;
  }
  _emitMatrix.copy(emitterMatrix);
  for (let i = 0; i < totalSpawn; i += 1) {
    const t = (i + 1) / totalSpawn;
    _emitMatrix.elements[12] = prev.x + dx * t;
    _emitMatrix.elements[13] = prev.y + dy * t;
    _emitMatrix.elements[14] = prev.z + dz * t;
    sys.spawn(1, emissionState, _emitMatrix);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function runEmissionBursts(sys: any, emissionState: any, emitterMatrix: THREE.Matrix4): void {
  while (emissionState.burstIndex < sys.emissionBursts.length &&
    sys.emissionBursts[emissionState.burstIndex].time <= emissionState.time) {
    if (Math.random() < sys.emissionBursts[emissionState.burstIndex].probability) {
      const count = sys.emissionBursts[emissionState.burstIndex].count.genValue(sys.memory, sys.time);
      emissionState.isBursting = true;
      emissionState.burstParticleCount = count;
      sys.spawn(count, emissionState, emitterMatrix);
      emissionState.isBursting = false;
    }
    emissionState.burstIndex += 1;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function accumulateEmission(sys: any, delta: number, emissionState: any, emitterMatrix: THREE.Matrix4): void {
  if (!sys.emitEnded) {
    emissionState.waitEmiting +=
      delta * sys.emissionOverTime.genValue(sys.memory, emissionState.time / sys.duration);
    if (emissionState.previousWorldPos !== undefined) {
      sys.temp.set(emitterMatrix.elements[12], emitterMatrix.elements[13], emitterMatrix.elements[14]);
      emissionState.travelDistance += emissionState.previousWorldPos.distanceTo(sys.temp);
      const emitPerMeter = sys.emissionOverDistance.genValue(sys.memory, emissionState.time / sys.duration);
      if (emissionState.travelDistance * emitPerMeter > 0) {
        const count = Math.floor(emissionState.travelDistance * emitPerMeter);
        emissionState.travelDistance -= count / emitPerMeter;
        emissionState.waitEmiting += count;
      }
    }
  }
  if (emissionState.previousWorldPos === undefined) {
    emissionState.previousWorldPos = new THREE.Vector3();
  }
  emissionState.previousWorldPos.set(emitterMatrix.elements[12], emitterMatrix.elements[13], emitterMatrix.elements[14]);
  emissionState.time += delta;
}

function patchEmissionDistribution(): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const proto = ParticleSystem.prototype as any;
  if (proto.__emitDistributionPatched) {return;}
  proto.__emitDistributionPatched = true;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  proto.emit = function (this: any, delta: number, emissionState: any, emitterMatrix: THREE.Matrix4): void {
    if (emissionState.time > this.duration) {
      if (this.looping) {
        emissionState.time -= this.duration;
        emissionState.burstIndex = 0;
        this.behaviors.forEach((behavior: { reset(): void }) => {
          behavior.reset();
        });
      } else if (!this.emitEnded && !this.onlyUsedByOther) {
        this.endEmit();
      }
    }
    this.normalMatrix.getNormalMatrix(emitterMatrix);
    const totalSpawn = Math.ceil(emissionState.waitEmiting);
    spawnDistributed(this, totalSpawn, emissionState, emitterMatrix);
    emissionState.waitEmiting -= totalSpawn;
    runEmissionBursts(this, emissionState, emitterMatrix);
    accumulateEmission(this, delta, emissionState, emitterMatrix);
  };
}

/** Read accessors - the batcher/scene stay module-private so nothing can
 *  attach behind attachSystem's probe-tagging or re-attach a reaped one. */
export function vfxBatcher(): BatchedRenderer | null { return batcher; }
export function vfxScene(): THREE.Scene | null { return scene; }
/** initVfx hasn't run - effects no-op rather than leak an orphan system. */
export function vfxReady(): boolean { return Boolean(batcher) && Boolean(scene); }

/** Perf-dump visibility: live one-shots in `live`, systems the batcher
 *  still holds, particles across them. A growing `systems` count under
 *  steady fire = a leak; growth only under explosions = honest load. */
let warmBuildsDrained = 0;
export function vfxStats(): { systems: number; tracked: number; particles: number; pooled: number; trails: number; queue: number; warmDrained: number } {
  let pooledN = 0;
  for (const pool of pools.values()) {pooledN += pool.length;}
  return { systems: batcher?.systemToBatchIndex.size ?? 0, tracked: live.size, particles: _liveParticles, pooled: pooledN, trails: activeTrailPs.size, queue: buildQueue.length, warmDrained: warmBuildsDrained };
}

let _liveParticles = 0;
// Quality scaler from the gpu ladder - quarks sim is pure CPU work, so
// on weak devices density trades for frame time before the pressure
// curve even engages. 1 = full detail.
let _qualityScale = 1;
export function setVfxQualityScale(q: number): void { _qualityScale = q; }

/** Particle-pressure LOD: bursts scale their count down as the global
 *  live-particle total climbs. Retuned 2026-12-12 after measured spikes
 *  convicted the old curve: quarks sim is ~4-5us per particle per update,
 *  so the frame budget is already blown at 2k live - a curve that STARTS
 *  thinning at 4k (old) never bites before the cost it exists to prevent.
 *  Full detail to 800, linear to 0.25 at 2.5k, floor beyond - the integral
 *  nature of live counts (1-2s particle lifetimes) means feedback must
 *  engage well before the red line, not at it. Post-veil hitch rows
 *  correlated 100-200ms frames with 2.7-5.3k live particles, so the old
 *  1.5k/6k curve still allowed the exact storm it existed to prevent. */
let burstAdmitAt = 0;
let burstAdmitParticles = 0;
const BURST_ADMIT_WINDOW_MS = 250;

/** Account a burst that was activated this instant but has not entered
 *  the live-particle census yet. Mass impacts otherwise all read the
 *  pre-storm census and every layer spawns at full density in one frame. */
export function noteBurstAdmission(count: number): void {
  const now = performance.now();
  if (now - burstAdmitAt > BURST_ADMIT_WINDOW_MS) {burstAdmitAt = now; burstAdmitParticles = 0;}
  burstAdmitParticles += count;
}

export function vfxPressure(): number {
  const now = performance.now();
  const admitted = now - burstAdmitAt <= BURST_ADMIT_WINDOW_MS ? burstAdmitParticles : 0;
  const particles = _liveParticles + admitted;
  let p = 1;
  if (particles > 2500) {p = 0.25;}
  else if (particles > 800) {p = 1 - ((particles - 800) / 1700) * 0.75;}
  // System count is its own CPU surface: a one-particle burst still pays
  // behavior evaluation, cohort lookup and scene attachment. Particle
  // pressure alone missed the join-wave state of hundreds of nearly empty
  // systems, so optional layers must thin on BOTH integrals.
  const systems = live.size + activeTrailPs.size + continuousPs.size;
  let s = 1;
  if (systems > 500) {s = 0.25;}
  else if (systems > 160) {s = 1 - ((systems - 160) / 340) * 0.75;}
  return Math.min(p, s) * _qualityScale;
}

// No live-system count cap - the old 320 limit culled the OLDEST system
// under sustained fire, which ate projectile trails mid-flight. The CPU
// bound is the 180m distance-pause + vfxPressure LOD instead; a system
// count that grows past those is a leak to hunt (vfxStats/dump), not a
// number to silently truncate.

/** Past this distance a burst is sub-pixel - pause its CPU sim entirely.
 *  batcher.update skips paused systems, so this is the only knob that
 *  shrinks the per-frame sim cost itself (the cap only bounds count).
 *  180m: at ~15px per particle across the map, mid-field explosions
 *  still animate but cross-map firefights stop paying quarks sim. */
const VFX_SIM_RADIUS_SQ = 180 * 180;
const lastCamPos = new THREE.Vector3();
let hasCamPos = false;
/** Admission-side distance test for owner-fed effects: past the simulation
 *  radius their particles are visually irrelevant and only get coarse-decayed
 *  anyway, so producers should not feed new ones. */
export function vfxBeyondSimRadius(pos: THREE.Vector3): boolean {
  return hasCamPos && pos.distanceToSquared(lastCamPos) > VFX_SIM_RADIUS_SQ;
}
/** Coarse age-step applied to distance-paused systems each bookkeeping
 *  pass (~15Hz) - sub-pixel at that range, so decay speed doesn't need
 *  to be frame-accurate, only fast enough that nothing hangs. */
const PAUSED_DECAY_S = 1;

// Dead-system starvation counters: trail systems live outside `live`
// (they're looping emitters owned by projectiles), so an owner that
// forgets dispose() leaves the system attached forever - batcher.update
// keeps simulating it. particleNum 0 across ~1s of frames = orphaned.
const starveFrames = new Map<IParticleSystem, number>();
const STARVE_LIMIT = 60;

// Trail lifecycle counters - written by QuarksTrail (trails live in
// vfx.ts) and read by the starve reaper here. Lives in the runtime so
// the reaper and the registry share one file's worth of state.
export const trailStats = {
  built: 0, reused: 0, noBatcher: 0, noRate: 0,
  reapedActive: 0, poolZombies: 0,
  /** Emitters caught mid-teleport by the central jump guard - counts how
   *  often a caller moved >EMIT_JUMP_M without resyncing (should trend 0). */
  teleportJumps: 0,
  /** Deposits refused inside emitSegment by the emit-time jump cut -
   *  sub-EMIT_JUMP discontinuities (correction glides) that would have
   *  drawn a smudge line. */
  emitCuts: 0,
};
/** An emitter that moved this far between emits is a teleport, not
 *  travel - a legit emitter covers ≤10m/frame even at 600m/s. */
// Backstop net only: the primary deposit cut (vfx.ts) is speed-scaled
// per-shell, so this fixed budget just needs to be big enough that NO
// legit frame of travel ever trips it - a 160m/s shell covers 30m in a
// single 187ms hitch frame, well inside normal play. Genuine teleports
// (respawn, resync sweep) are hundreds of meters; 120m still catches
// every one of them.
const EMIT_JUMP_M = 120;

/** Top-10 deposit spans measured pre-batcher - the chord emit() was
 *  about to paint. History, not snapshot: a smear that painted and
 *  resynced still leaves its row in the dump. */
const TOP_DEP = 10;
const topDep: { name: string; gapM: number }[] = [];
function recordDep(name: string, gapM: number): void {
  if (topDep.length === TOP_DEP && gapM <= topDep[TOP_DEP - 1]!.gapM) {return;}
  topDep.push({ name, gapM });
  topDep.sort((a, b): number => b.gapM - a.gapM);
  if (topDep.length > TOP_DEP) {topDep.pop();}
}
export function depGaps(): { name: string; gapM: number }[] { return topDep; }
// Trails are exempt from the distance-pause AND the starve-reaper's
// delete path - membership is what `owns this system` means here.
export const activeTrailPs = new Set<ParticleSystem>();

// One-shot freelist: ParticleSystem construction builds ~30 behavior
// objects per burst - the burst-frame spikes. Finished systems restart
// cleanly, so pool them by config kind instead of rebuilding each hit.
const kindOf = new Map<ParticleSystem, string>();
/** Cold-build counts by pool key - a hitch row can say ParticleEmitter:xN,
 *  but only this says WHICH effect family still missed its warm pool. */
const coldBuilds = new Map<string, { n: number; late: number }>();
const activeByKind = new Map<string, { cur: number; peak: number; hits: number }>();
let firstColdAt = 0;

function noteCheckout(kind: string): void {
  const a = activeByKind.get(kind) ?? { cur: 0, peak: 0, hits: 0 };
  a.cur += 1;
  a.peak = Math.max(a.peak, a.cur);
  activeByKind.set(kind, a);
}
// Pooled entries carry the time they went idle - growth is unbounded
// (peak demand IS the right size) but idle entries decay back down to
// POOL_FLOOR so a burst spike doesn't pin capacity forever.
export const pools = new Map<string, { ps: ParticleSystem; idleAt: number }[]>();
const attached = new WeakSet<ParticleSystem>();
// Systems parked in a pool are detached from the batcher - an idle system
// still iterates in batcher.update when attached, and ~30k parked systems
// was ~13ms of pure wasted sim per frame. The set only marks "owned by a
// pool" so the starve reaper never disposes one.
export const pooled = new WeakSet<ParticleSystem>();
// Persistent owner-fed systems (continuous puff streams): neither one-shot
// `live` nor parked pool entries, but still intentionally attached while
// their owner exists. Membership only exempts the starvation reaper; the
// distance pause still applies because they are not projectile trails.
export const continuousPs = new Set<ParticleSystem>();
// Dynamic-pool shrink: an entry idle this long beyond the floor is pure
// cost - the floor keeps a warm minimum per kind.
const POOL_IDLE_MS = 30_000;
const POOL_FLOOR = 4;
// Hard ceiling across ALL pools - the floor is per-key, so key
// fragmentation (thousands of one-shot buckets) can't pin capacity again.
const POOL_MAX_TOTAL = 1500;

function detachSystem(ps: ParticleSystem): void {
  batcher?.deleteSystem(ps);
  scene?.remove(ps.emitter);
  attached.delete(ps);
}

/** The ONE pool-return path: park the system OUT of the batcher so it
 *  costs nothing per frame, then record it for reuse. Checkout re-attaches
 *  through activateSystem → attachSystem. */
export function returnSystem(ps: ParticleSystem, key: string): void {
  const a = activeByKind.get(key);
  if (a) {a.cur = Math.max(0, a.cur - 1);}
  const pool = pools.get(key) ?? [];
  pool.push({ ps, idleAt: performance.now() });
  pooled.add(ps);
  pools.set(key, pool);
  detachSystem(ps);
}

// Preallocate every batch past combat peak. The library starts at 1000
// particles and expands by disposing/recreating the whole instanced
// geometry in the middle of update(); doing that with in-use GPU resources
// is a driver-stall risk even when the CPU fill is only a few ms. 8192
// rounds up to a 16000-particle backing store (about 1MB per float32
// stream), small enough that always paying it beats a mid-fight realloc.
const VFX_BATCH_PREALLOC = 8192;

function preexpandBatch(ps: ParticleSystem): void {
  const index = batcher?.systemToBatchIndex.get(ps);
  const batch = index === undefined ? undefined : batcher?.batches[index] as {
    maxParticles?: number;
    expandBuffers?(target: number): void;
  } | undefined;
  if (!batch || typeof batch.expandBuffers !== 'function') {return;}
  if ((batch.maxParticles ?? 0) <= VFX_BATCH_PREALLOC) {batch.expandBuffers(VFX_BATCH_PREALLOC);}
}

export function attachSystem(ps: ParticleSystem): void {
  // `attached` is only a fast path, not ownership truth: quarks can
  // self-dispose a system whose emitter loses its Scene root, and early
  // calls before initVfx used to mark the WeakSet without attaching at
  // all. Reattach whenever either half of the live attachment is missing.
  if (attached.has(ps) && batcher?.systemToBatchIndex.has(ps) && ps.emitter.parent === scene) {return;}
  batcher?.addSystem(ps);
  if (batcher?.systemToBatchIndex.has(ps)) {preexpandBatch(ps);}
  scene?.add(ps.emitter);
  // Aim-probe tag - a crosshair hit on a live Points cloud resolves back
  // to the system (paused/particle count) instead of an anonymous blur.
  markProbe(ps.emitter as unknown as THREE.Object3D, { kind: 'quarks', ps });
  attached.add(ps);
}

export function takeSystem(kind: string, build: () => ParticleSystem): ParticleSystem {
  const ps = pools.get(kind)?.pop()?.ps;
  const st = window.__vfxStats;
  if (ps) {
    if (st) {st.hits += 1;} pooled.delete(ps);
    const a = activeByKind.get(kind);
    if (a) {a.hits += 1;}
    // Pooled systems can come back parked distance-paused (the flag lives
    // on the system, not in restart()) - a paused reuse emits nothing.
    ps.paused = false;
    noteCheckout(kind);
    return ps;
  }
  if (st) {st.misses += 1;}
  const now = performance.now();
  if (firstColdAt === 0) {firstColdAt = now;}
  const cold = coldBuilds.get(kind) ?? { n: 0, late: 0 };
  cold.n += 1;
  // Late misses separate one-time concurrency growth from an ongoing
  // reuse failure - the total alone convicts neither.
  if (now - firstColdAt > 8000) {cold.late += 1;}
  coldBuilds.set(kind, cold);
  const n = build();
  kindOf.set(n, kind);
  noteCheckout(kind);
  return n;
}

/** Resync quarks' emit-over-distance bookkeeping to the emitter's current
 *  position. restart() only clears waitEmiting - travelDistance and
 *  previousWorldPos survive, so after any teleport (pool reuse, unpause
 *  drift) the next emit() would read the jump as one giant deposit and
 *  dump N particles at a single point: the "first particle duplicated,
 *  too bright, lingering" blob. `??=` matters - `?.set` on a missing
 *  vector no-ops and quarks re-reads the stale emitter.matrixWorld. */
export function resyncEmission(ps: IParticleSystem, em: THREE.Object3D): void {

  const st = (ps as ParticleSystem).emissionState as {
    travelDistance: number;
    waitEmiting: number;
    previousWorldPos?: THREE.Vector3;
  };
  st.travelDistance = 0;
  st.waitEmiting = 0;
  // emit() distances previousWorldPos against emitter.matrixWorld - a
  // stale matrix (previous owner's parked transform, or a position just
  // written this frame) cashes the whole teleport as one giant deposit.
  // Refresh it so position and matrix agree before the next emit.
  em.updateMatrixWorld(true);
  const e = em.matrixWorld.elements;
  (st.previousWorldPos ??= new THREE.Vector3()).set(e[12]!, e[13]!, e[14]!);
}

/** The ONE checkout path for a takeSystem() result - reset-to-clean-state
 *  on reuse (the pooled-emitter contract: teleport ≠ travel, pool entries
 *  may come back paused, restart() leaves distance bookkeeping stale).
 *  Every pooled activation must go through here: position + optional
 *  orientation, attach, restart, resync - a call site that hand-sequences
 *  the steps can skip resyncEmission and re-introduce the teleport-debt
 *  muzzle blob. */
export function activateSystem(ps: ParticleSystem, pos: THREE.Vector3, quat?: THREE.Quaternion): void {
  ps.paused = false;
  ps.emitter.position.copy(pos);
  if (quat) {ps.emitter.quaternion.copy(quat);}
  attachSystem(ps);
  ps.restart();
  resyncEmission(ps, ps.emitter);
}

function reapStarved(ps: IParticleSystem): void {
  // A paused system is suspended on purpose (out of sim range), not
  // orphaned - it emits nothing so particleNum sits at 0 and the reaper
  // would delete live projectile trails ~4s after they leave 180m.
  if ((ps as ParticleSystem).paused) {
    starveFrames.delete(ps);
    return;
  }
  // Active projectile trails aren't in live/pooled, so they'd land here
  // whenever their emitter stops moving ~4s (rested bomblet, pre-launch).
  // Deleting the system while a Projectile still owns it leaves a zombie
  // that dispose() pools - every later reuse renders nothing.
  if (activeTrailPs.has(ps as ParticleSystem)) {
    const s = ps.particleNum === 0 ? (starveFrames.get(ps) ?? 0) + 1 : 0;
    if (s === STARVE_LIMIT) {
trailStats.reapedActive += 1;
      // Reap for real - a looping trail system whose owner left the
      // world without dispose() stays attached FOREVER otherwise: a
      // parked emitter holding a stale matrixWorld is exactly the
      // object that cashes a later teleport as one giant deposit.
      // emitSegment() re-attaches on the next emit if the owner was
      // merely stalled (rested bomblet), so this is self-healing.
      activeTrailPs.delete(ps as ParticleSystem);
      detachSystem(ps as ParticleSystem);
      starveFrames.delete(ps);
      return;
    }
    if (s) {starveFrames.set(ps, s);} else {starveFrames.delete(ps);}
    return;
  }
  const starved = ps.particleNum === 0 ? (starveFrames.get(ps) ?? 0) + 1 : 0;
  if (starved > STARVE_LIMIT) {
    detachSystem(ps as ParticleSystem); // else attachSystem's guard makes re-attach a silent no-op
    starveFrames.delete(ps);
  } else if (starved) {starveFrames.set(ps, starved);}
  else {starveFrames.delete(ps);}
}

// Sim decimation: systems normally keep the 30Hz two-frame cadence, but
// large combat bursts spread across three or four frames. Slots repeat
// mod 12, the common multiple of those strides, so each cadence stays
// evenly balanced without reshuffling live systems.
const simCohorts = new WeakMap<IParticleSystem, number>();
const simLastFrame = new WeakMap<IParticleSystem, number>();
const simSystemScratch: IParticleSystem[] = [];
let nextSimCohort = 0;
let simFrame = 0;

export function vfxSimStride(systemCount: number): number {
  if (systemCount >= 420) {return 4;}
  if (systemCount >= 220) {return 3;}
  return 2;
}

function simCohortOf(ps: IParticleSystem): number {
  let c = simCohorts.get(ps);
  if (c === undefined) {
    c = nextSimCohort % 12;
    nextSimCohort += 1;
    simCohorts.set(ps, c);
  }
  return c;
}

function startLifeMax(ps: IParticleSystem): number {
  const life = (ps as ParticleSystem).startLife as unknown as { a?: number; b?: number; value?: number };
  if (typeof life.b === 'number') {return life.b;}
  if (typeof life.value === 'number') {return life.value;}
  if (typeof life.a === 'number') {return life.a;}
  return Infinity;
}

function simStrideFor(ps: IParticleSystem, baseStride: number): number {
  // Newborn particles are aged by the whole cohort quantum before their
  // first render. At high load that quantum reaches the 0.1s clamp, so a
  // 0.08-0.35s tracer can die without ever being visible (the zero-
  // particle longbow/flak rows). Short-lived continuous trails carry few
  // live particles by definition; keep their cadence exact instead of
  // thinning them into nonexistence.
  return activeTrailPs.has(ps as ParticleSystem) && startLifeMax(ps) <= 0.35 ? 1 : baseStride;
}

function simulateCohort(b: BatchedRenderer, dt: number): void {
  const baseStride = vfxSimStride(b.systemToBatchIndex.size);
  const phase = simFrame % baseStride;
  // Snapshot keys into a reusable scratch first: a system's first update
  // can re-add itself to the batcher, and live Map iteration would then
  // visit it a second time in the same frame.
  for (const ps of b.systemToBatchIndex.keys()) {simSystemScratch.push(ps);}
  for (const ps of simSystemScratch) {
    const stride = simStrideFor(ps, baseStride);
    if (simCohortOf(ps) % stride !== phase % stride) {continue;}
    const st = (ps as ParticleSystem).emissionState as { previousWorldPos?: THREE.Vector3 };
    const prev = st.previousWorldPos;
    if (prev) {
      const e = (ps as ParticleSystem).emitter.matrixWorld.elements;
      const jx = e[12]! - prev.x, jy = e[13]! - prev.y, jz = e[14]! - prev.z;
      recordDep((ps as { name?: string }).name ?? '?', Math.hypot(jx, jy, jz));
      if (jx * jx + jy * jy + jz * jz > EMIT_JUMP_M * EMIT_JUMP_M) {
        resyncEmission(ps as ParticleSystem, (ps as ParticleSystem).emitter as unknown as THREE.Object3D);
        trailStats.teleportJumps += 1;
      }
    }
    // Cadence changes must integrate the actual number of elapsed frames;
    // otherwise crossing a load threshold would silently stretch or compress
    // emission rate and particle lifetime.
    const last = simLastFrame.get(ps);
    const frames = last === undefined ? stride : Math.max(1, simFrame - last);
    (ps as unknown as { update(d: number): void }).update(dt * frames);
    simLastFrame.set(ps, simFrame);
  }
  simSystemScratch.length = 0;
  simFrame += 1;
  // Buffer composition still runs once per two frames. It is an
  // all-particles pass, so doing it at the finest simulation cadence would
  // hand back exactly the CPU the staggered simulation just saved.
  if ((simFrame & 1) === 1) {for (const batch of b.batches) {batch.update();}}
}
// Burst construction stagger: a multi-layer explosion builds all its
// ParticleSystems in one call (~15ms measured worst-case). Cold builds
// (empty pool bucket) are queued and drain one per frame - a frame or
// two of stagger between layers reads as the effect evolving, and warm
// restarts bypass the queue entirely.
export const buildQueue: (() => void)[] = [];
// A burst should only ever land in-frame when it's a warm restart -
// a cold build is ~2ms of behavior-object construction, and a fresh
// explosion stacks several. Peek at the pool: non-empty = warm, build
// now; empty (or far, where a frame of delay is invisible) = enqueue.
// The queue cap degrades to immediate builds under sustained spam.
export function queueIfCold(key: string): boolean {
  if ((pools.get(key)?.length ?? 0) > 0) {return false;}
  return buildQueue.length < 12;
}

/** Boot-warm validation cannot validate systems still parked in the cold-
 *  build queue. Draining is correct only behind the veil: construction cost
 *  is exactly what warmup exists to pay, while live play keeps the one-per-
 *  frame stagger. Returns the drained count for warm diagnostics. */
export function drainVfxBuildQueue(max = 200): number {
  let n = 0;
  while (buildQueue.length > 0 && n < max) {
    const job = buildQueue.shift()!;
    job();
    n += 1;
  }
  warmBuildsDrained += n;
  return n;
}
// Pause/prune bookkeeping runs at 15Hz - a ~66ms lag on distance-pause or
// one-shot teardown is invisible, and rescanning every system every frame
// was the last per-frame O(systems) cost in vfx.
let prunePhase = 0;

/** Distance-pause / suspend-decay for one system. Far systems get a coarse
 *  manual age step (batcher.update skips paused ones, so their particles
 *  would hang mid-air forever); near systems just unpause. Both resync the
 *  emission state first - emitSegment keeps writing emitter.position while
 *  paused, but previousWorldPos only advances inside emit(), so without
 *  the resync the suspended drift cashes as one giant travel jump. */
function startSizeMax(ps: IParticleSystem): number {
  const sz = (ps as ParticleSystem).startSize as unknown as { a?: number; b?: number; value?: number };
  if (typeof sz?.b === 'number') {return sz.b;}
  if (typeof sz?.value === 'number') {return sz.value;}
  if (typeof sz?.a === 'number') {return sz.a;}
  return 0.1;
}

// Per-system pause radius from the pixel rule (same invariant as the
// ribbon LOD): culling is only imperceptible when the particles are
// sub-pixel. A 0.15m tracer ember hits 1px at ~105m (1080p/75deg); a 2m
// explosion fragment is crisp past a kilometer - one fixed radius was
// wrong for both ends in opposite directions. d = size*H/(2*tan(fov/2))
// at 1px, floored at the historical 180m so nothing regress-culls, and
// capped so a giant one-shot never simulates forever.
function simRadiusSq(ps: IParticleSystem): number {
  const d = Math.max(180, Math.min(900, startSizeMax(ps) * 704));
  return d * d;
}

function tickSuspended(ps: IParticleSystem, em: THREE.Object3D, camPos: THREE.Vector3): void {
  const far = em.position.distanceToSquared(camPos) > simRadiusSq(ps);
  if (!far) {
    if ((ps as ParticleSystem).paused) {resyncEmission(ps, em);}
    (ps as ParticleSystem).paused = false;
    return;
  }
  resyncEmission(ps, em);
  (ps as ParticleSystem).paused = false;
  // quarks marks update() private in its typings though it's the method
  // BatchedRenderer.update calls per frame - the cast is the same call,
  // scoped to this one system.
  (ps as unknown as { update(d: number): void }).update(PAUSED_DECAY_S);
  (ps as ParticleSystem).paused = true;
}

function shrinkPools(now: number): void {
  let total = 0;
  for (const [kind, pool] of pools) {
    for (let i = pool.length - 1; i >= POOL_FLOOR; i -= 1) {
      if (now - pool[i]!.idleAt <= POOL_IDLE_MS) {continue;}
      const {ps} = pool[i]!;
      pool[i] = pool[pool.length - 1]!;
      pool.pop();
      retirePooled(ps);
    }
    if (pool.length === 0) {pools.delete(kind);}
    else {total += pool.length;}
  }
  // Global ceiling: evict the oldest idle entries when the pool census
  // exceeds POOL_MAX_TOTAL - a fragmented key space must not convert into
  // unbounded parked systems again.
  if (total > POOL_MAX_TOTAL) {
    type Entry = { ps: ParticleSystem; idleAt: number; pool: { ps: ParticleSystem; idleAt: number }[] };
    const all: Entry[] = [];
    for (const pool of pools.values())
      {for (const e of pool) {all.push({ ps: e.ps, idleAt: e.idleAt, pool });}}
    all.sort((a, b): number => a.idleAt - b.idleAt);
    for (let i = 0; i < all.length - POOL_MAX_TOTAL; i += 1) {
      const e = all[i]!;
      const idx = e.pool.findIndex((x): boolean => x.ps === e.ps);
      if (idx !== -1) {e.pool.splice(idx, 1);}
      retirePooled(e.ps);
    }
    for (const [kind, pool] of pools) {if (pool.length === 0) {pools.delete(kind);}}
  }
}



function runBookkeeping(camPos?: THREE.Vector3): void {
  // Distance-pause BEFORE the batch sim: skip offscreen systems this frame.
  // Covers every attached system (live bursts AND projectile trails).
  let particles = 0;
  if (batcher) {
    for (const ps of batcher.systemToBatchIndex.keys()) {
      particles += ps.particleNum;
      // Trails are exempt from the 180m distance-pause: a suspended system
      // emits nothing, so the particle trail would freeze mid-flight even
      // while the projectile keeps going - and trails are cheap continuous
      // emitters compared to the multi-layer bursts this pause exists for.
      if (camPos && !activeTrailPs.has(ps as ParticleSystem))
        {tickSuspended(ps, ps.emitter as unknown as THREE.Object3D, camPos);}
      if (live.has(ps as ParticleSystem) || pooled.has(ps as ParticleSystem) || continuousPs.has(ps as ParticleSystem)) {continue;}
      reapStarved(ps);
    }
  }
  // Prune finished one-shots - emission ends at `duration`; particles
  // may outlive it, but quarks keeps rendering them until they die, so
  // the system must stay attached until then. `particleNum` is the
  // truth, not the clock. The pressure census above counts every attached
  // system, including trails: they are most of the particle load and must
  // not be invisible to the LOD curve.
  for (const ps of live) {
    if (ps.time >= ps.duration && ps.particleNum === 0) {
      const kind = kindOf.get(ps);
      if (kind) {
        returnSystem(ps, kind);
        live.delete(ps);
        continue;
      }
      detachSystem(ps);
      live.delete(ps);
    }
  }
  _liveParticles = particles;
  shrinkPools(performance.now());
}

// The contract half of the dynamic pool: entries idle past the keep-alive
// window are retired back toward POOL_FLOOR - capacity tracks demand
// instead of staying pinned at the all-time peak.
function retirePooled(ps: ParticleSystem): void {
  pooled.delete(ps);
  ps.dispose();
}

// Sim-lab overlay: while the lab view is open it steers the distance-
// pause bookkeeping at ITS camera - lab entities near world origin would
// otherwise read as >180m from the game camera and freeze mid-flight.
let camOverride: THREE.Vector3 | null = null;
export function setVfxCamOverride(p: THREE.Vector3 | null): void { camOverride = p; }

/** Runtime-owned emitter motion (VFX overhaul P1). A host registers ONE
 *  driver per trail pack; updateVfx samples the host's pos each frame and
 *  makes the only emit-vs-jump decision - a discontinuity (latency advance,
 *  ray-burst discharge, resync sweep) cuts ribbons + resyncs emitters here,
 *  so callers never declare teleports and a forgotten one can't streak. */
export interface TrailDriverHost {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  /** False while the host is dead/detonated - layers fade but stop emitting. */
  emitting?(): boolean;
  /** Extra gate for ribbon pushes only - a resting host shouldn't pile
   *  co-located samples while its dot emitters still sparkle. */
  ribbonEmitting?(): boolean;
  /** Host's jump policy: how far one tick's move can reach before it
   *  counts as a discontinuity. Default: ~3 frames of travel + 4m slack. */
  maxStep?(dt: number): number;
  /** Default true: emit on the jump frame (each layer's own cut swallows
   *  the deposit). False = suppress emit+push on discontinuity frames -
   *  correction-sweep hosts, where the sweep IS the motion to hide. */
  emitOnJump?: boolean;
}
export interface DriveLayer { emitSegment(dt?: number): void; teleport(): void }
// `follow` is the live-pos anchor RibbonTrail re-pins its head to - the
// driver binds it so the tip tracks the host between pushes instead of
// rendering one frame of travel behind.
export interface DriveRibbon { push(pos: THREE.Vector3, vel: THREE.Vector3): void; clear(): void; follow?: THREE.Vector3 | null; followManaged?: boolean }

const drivers = new Set<TrailDriver>();
export function trailDriverCount(): number { return drivers.size; }

export class TrailDriver {
  private readonly last = new THREE.Vector3(Number.NaN, 0, 0);
  private readonly ribbonEpochs = new WeakMap<object, number>();
  constructor(
    private readonly host: TrailDriverHost,
    private readonly emitters: DriveLayer[],
    private readonly ribbons: DriveRibbon[] = [],
  ) {
    for (const r of this.ribbons) {this.bindRibbon(r);}
    drivers.add(this);
  }

  private bindRibbon(r: DriveRibbon): void {
    r.follow = this.host.pos;
    r.followManaged = true;
    const epoch = (r as { acquireEpoch?: number }).acquireEpoch;
    if (epoch !== undefined) {this.ribbonEpochs.set(r, epoch);}
  }

  /** A probe can revive when the SAME pooled object is reissued before the
   *  leaked driver's next tick. The acquisition epoch still names the old
   *  checkout, so reuse never adopts the new owner's slot. */
  private deadRibbon(r: DriveRibbon): boolean {
    const probe = (r as { slotAlive?: () => boolean }).slotAlive;
    if (probe !== undefined && !probe.call(r)) {return true;}
    const epoch = (r as { acquireEpoch?: number }).acquireEpoch;
    const bound = this.ribbonEpochs.get(r);
    return epoch !== undefined && bound !== undefined && epoch !== bound;
  }
  release(): void { drivers.delete(this); }

  /** Declared teleport: the host re-anchored on purpose (wire-echo
   *  reanchor, rope reel) - clear ribbon samples + resync the jump
   *  baseline so the next tick reads it as fresh travel, not a
   *  discontinuity the central guard has to infer. */
  teleport(): void {
    for (const r of this.ribbons) {r.clear();}
    for (const e of this.emitters) {e.teleport();}
    this.last.copy(this.host.pos);
  }

  /** Echo re-anchor splice: the host corrected its sim position by a
   *  small delta mid-flight. Ribbons shift their whole strip rigidly
   *  (no visible reset - the old behavior cleared the trail every 400ms
   *  reseat); emitters only resync their travel baseline, which costs
   *  them nothing since already-emitted particles are world-space. */
  splice(dx: number, dy: number, dz: number): void {
    for (const r of this.ribbons) {
      (r as DriveRibbon & { shift?(x: number, y: number, z: number): void }).shift?.(dx, dy, dz);
    }
    for (const e of this.emitters) {e.teleport();}
    this.last.copy(this.host.pos);
  }

  /** Late-acquired ribbon joins the managed list - same follow bind and
   *  same worldpos push/jump-clear the ctor ribbons get. */
  add(r: DriveRibbon): void {
    this.bindRibbon(r);
    this.ribbons.push(r);
  }

  tick(dt: number): void {
    if (dt <= 0) {return;} // paused fx clock - pos is frozen, don't misread a seek as travel
    // Self-eject when every managed ribbon is a dead slot and there are no
    // emitters left to drive: an owner that abandons its driver (resync
    // mass-drop, un-disposed recreate) otherwise ticks forever, pushing
    // into reaped slots - the sentry zombiePushes flood (800+/sec live).
    if (this.abandoned()) {
      this.release();
      return;
    }
    const { pos, vel } = this.host;
    // First tick: the host may already have been advanced since the
    // emitters' previousWorldPos was synced (remote spawn's latency
    // lead). NaN reads as "no jump" and emits anyway - depositing a
    // spawn→advanced chord. Resync before the first emit instead.
    if (!Number.isFinite(this.last.x)) {
      for (const e of this.emitters) {e.teleport();}
      this.last.copy(pos);
    }
    // Same budget the old host-side backstop used: ~3 frames of legit
    // travel + slack - beyond that it's a discontinuity every layer cuts.
    const maxStep = this.host.maxStep?.(dt) ?? vel.length() * dt * 3 + 4;
    const jump = pos.distanceToSquared(this.last) > maxStep * maxStep;
    // A stopped host never emits across the gap, so the clear only destroys
    // history: a shell's death-snap (server contact vs replica pos, meters
    // of correction) used to wipe the entire visible trail the instant it
    // hit - exactly when the tail should be fading out.
    const emitting = this.host.emitting?.() ?? true;
    if (jump && emitting) {
      for (const r of this.ribbons) {r.clear();}
      for (const e of this.emitters) {e.teleport();}
    }
    if (this.shouldEmit(jump)) {this.emit(dt);}
    this.last.copy(pos);
  }

  // Self-eject test: every managed ribbon is a dead slot and there are no
  // emitters left to drive - an owner that abandons its driver otherwise
  // ticks forever, pushing into reaped slots.
  private abandoned(): boolean {
    // Every managed ribbon a dead slot = the owner's dispose ran (owner
    // dispose always pairs with driver release) or a purge mass-disposed
    // them - either way a still-ticking driver is leaked, and its
    // emitters only deposit noise at a frozen position. The emitters
    // non-empty exemption made this dead code for projectiles, whose
    // drivers always carry [trail]: they leaked forever (zombiesoak
    // 2026-12-14: pushes into pooled slots from live updateVfx ticks).
    return this.ribbons.length > 0 && this.ribbons.every((r) => {
      // No liveness probe = death unprovable - default alive: a wrong
      // eject kills live emission, a wrong keep only leaks a tick.
      return (r as { slotAlive?: () => boolean }).slotAlive !== undefined && this.deadRibbon(r);
    });
  }

  private shouldEmit(jump: boolean): boolean {
    if (!(this.host.emitting?.() ?? true)) {return false;}
    // Even on the jump frame layers emit by default - their own skipSeg/
    // jump-cut swallows the deposit; emitOnJump=false covers hosts whose
    // correction sweep IS the motion to hide.
    return !jump || this.host.emitOnJump !== false;
  }

  private emit(dt: number): void {
    const { pos, vel } = this.host;
    for (const e of this.emitters) {e.emitSegment(dt);}
    if (this.host.ribbonEmitting?.() ?? true) {
      for (const r of this.ribbons) {
        // Dead handles are dropped, never pushed (the ownership contract
        // from RibbonTrail, implemented once here instead of N owner
        // call sites): a shell whose coil/armed layer was reaped or
        // purge-disposed mid-flight keeps feeding its LIVE layers - the
        // all-dead self-eject can't cover partial death, and pushing the
        // dead slot is exactly the zombiePushes flood (online soak
        // 2026-12-14: proj:plasmagun/disc over the wire). No splice -
        // driver.ribbons IS the owner's array by design (driver.add
        // relies on the sharing); an unprobeable handle defaults alive.
        if ((r as { slotAlive?: () => boolean }).slotAlive !== undefined && this.deadRibbon(r)) {continue;}
        r.push(pos, vel);
      }
    }
  }
}

type VfxTickHook = (dt: number) => void;
const vfxTickHooks = new Set<VfxTickHook>();
/** Continuous-effect owners register their idle sweeps here; one-shot
 *  bookkeeping cannot know when an actor simply stopped calling. */
export function registerVfxTickHook(hook: VfxTickHook): void { vfxTickHooks.add(hook); }

export function updateVfx(dt: number, camPos?: THREE.Vector3): void {
  // Spike attribution: the vfx perf line is one number over four phases,
  // and a 60-130ms single-frame hit leaves no fingerprint otherwise.
  // Over 20ms, name the guilty phase (build = a deferred system build,
  // sim = the batcher particle update, book = bookkeeping/sweeps).
  const t0 = performance.now();
  const effectiveCam = camOverride ?? camPos;
  if (effectiveCam) {lastCamPos.copy(effectiveCam); hasCamPos = true;}
  for (const d of drivers) {d.tick(dt);}
  for (const hook of vfxTickHooks) {hook(dt);}
  const tDrv = performance.now();
  let built = '';
  if (buildQueue.length > 0) {const job = buildQueue.shift()!; const n = (job as { __vfxName?: string }).__vfxName; built = n ?? '?'; job();}
  const tBld = performance.now();
  if ((prunePhase += 1) >= 4) {
    prunePhase = 0;
    runBookkeeping(effectiveCam);
  }
  const tBook = performance.now();
  if (batcher) {
    // Central teleport guard rides simulateCohort: emit() turns emitter
    // travel into particle deposits along the whole jump, so unknown
    // teleports are cut before that system's next emission.
    simulateCohort(batcher, dt);
  }
  const total = performance.now() - t0;
  lastUpdateVfxMs = total;
  if (total > 8) {
    const simMs = performance.now() - tBook;
    vfxSpikeLog({ t: Math.round(performance.now()), total: Math.round(total), drivers: Math.round(tDrv - t0), build: Math.round(tBld - tDrv), buildWhat: built, book: Math.round(tBook - tBld), sim: Math.round(simMs), systems: batcher ? batcher.systemToBatchIndex.size : 0, live: _liveParticles, queue: buildQueue.length });
  }
}

/** One warn per spike, throttled - the gameLoop perf line only keeps a
 *  max, so without this the phase breakdown of a one-frame hit is gone. */
let lastSpikeLogAt = 0;
function vfxSpikeLog(info: Record<string, unknown>): void {
  const now = performance.now();
  if (now - lastSpikeLogAt < 2000) {return;}
  lastSpikeLogAt = now;
  vfxSpikes.push(info);
  if (vfxSpikes.length > 8) {vfxSpikes.shift();}
}
/** Ring of recent spike breakdowns - read into the diagnostics dump. */
export const vfxSpikes: Record<string, unknown>[] = [];
/** Self-measured cost of the last updateVfx call - the gameLoop outer
 *  span diffs against this to prove whether a spike lives inside or in
 *  the thin shell around it (the 57-129ms unattributed hit class). */
export let lastUpdateVfxMs = 0;

/** Pool inventory + batcher census - a trailKind whose pool keeps a dead
 *  system shows as depth with broken renders. paused/pooled/starved/
 *  buildQueue expose the suspended-work surface the plain counts hide. */
export function poolDump(): Record<string, unknown> {
  // Per-kind rollups stay small; the raw key->count map exploded the
  // diag paste (config-fingerprint keys run hundreds of chars). Keep the
  // distinct-key count and the deepest few pools instead - a stuck pool
  // still shows up by depth.
  const byKind: Record<string, { pools: number; depth: number }> = {};
  const top: { k: string; n: number }[] = [];
  for (const [k, v] of pools) {
    const kind = k.split(/[:,]/, 1)[0] ?? k;
    const roll = byKind[kind] ?? (byKind[kind] = { pools: 0, depth: 0 });
roll.pools += 1;
    roll.depth += v.length;
    top.push({ k, n: v.length });
  }
  top.sort((a, b): number => b.n - a.n);
  const topPools = top.slice(0, 8).map((t): string => `${t.n}x ${t.k.slice(0, 80)}`);
  const coldTop = [...coldBuilds.entries()]
    .toSorted((a, b): number => b[1].n - a[1].n)
    .slice(0, 8)
    .map(([k, n]): string => {
      const a = activeByKind.get(k);
      return `${n.n}x${n.late > 0 ? ` late${n.late}` : ''}${a ? ` act${a.cur}/pk${a.peak}/hit${a.hits}` : ''} ${k.slice(0, 100)}`;
    });
  let paused = 0, pooledN = 0;
  if (batcher) {
    for (const ps of batcher.systemToBatchIndex.keys()) {
      if ((ps as ParticleSystem).paused) {paused += 1;}
    }
  }
  for (const v of pools.values()) {pooledN += v.length;}
  return {
    batcherSystems: batcher ? batcher.systemToBatchIndex.size : 0,
    live: live.size,
    liveParticles: _liveParticles,
    paused, pooled: pooledN,
    starveWatch: starveFrames.size,
    buildQueue: buildQueue.length,
    activeTrails: activeTrailPs.size,
    poolKeys: pools.size,
    poolKinds: byKind,
    topPools,
    coldTop,
  };
}
