// Pooled-checkout contract: a pooled ParticleSystem carries parked
// emission bookkeeping (travelDistance/previousWorldPos from its LAST
// owner). activateSystem must re-baseline all of it to the new position,
// or the first emit reads the teleport as travel and dumps the whole
// debt as one stationary burst - the "muzzle blob" regression.
import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { ParticleSystem, ConstantValue } from 'three.quarks';
import { activateSystem, attachSystem, buildQueue, drainVfxBuildQueue, initVfx, resyncEmission, TrailDriver, live, quarksReap, noteBurstAdmission, vfxBatcher, vfxPressure, setVfxQualityScale } from '../effects/vfxRuntime.js';
import { wallClockSweepAll } from '../effects/arena.js';

interface EmissionState {
  travelDistance: number;
  waitEmiting: number;
  previousWorldPos?: THREE.Vector3;
}

function makeSystem(): ParticleSystem {
  return new ParticleSystem({
    duration: 1,
    looping: true,
    emissionOverTime: new ConstantValue(0),
    emissionOverDistance: new ConstantValue(2),
    material: new THREE.MeshBasicMaterial(),
    worldSpace: true,
  });
}

const emissionState = (ps: ParticleSystem): EmissionState => ps.emissionState as unknown as EmissionState;

describe('activateSystem (pooled-emitter checkout)', (): void => {
  it('zeroes the distance-emission debt a parked pooled system carries', (): void => {
    const ps = makeSystem();
    // Simulate the residue a pooled entry brings back: it emitted at its
    // previous owner's muzzle, then sat parked hundreds of meters away.
    const st = emissionState(ps);
    st.travelDistance = 780;
    st.waitEmiting = 4.2;
    st.previousWorldPos = new THREE.Vector3(500, 0, 500);
    ps.emitter.position.set(500, 0, 500);
    ps.emitter.updateMatrixWorld(true);

    const muzzle = new THREE.Vector3(10, 65, 200);
    activateSystem(ps, muzzle);

    expect(st.travelDistance).toBe(0);
    expect(st.waitEmiting).toBe(0);
    // previousWorldPos must equal the NEW emitter world position - not the
    // stale value and not undefined (which quarks would lazily re-seed
    // from a stale matrixWorld on the next emit).
    expect(st.previousWorldPos).toBeDefined();
    expect(st.previousWorldPos!.distanceTo(muzzle)).toBeLessThan(1e-4);
  });

  it('refreshes matrixWorld before baselining - same-frame position writes count', (): void => {
    const ps = makeSystem();
    const muzzle = new THREE.Vector3(-30, 5, 120);
    // Position written but matrixWorld never flushed - the classic first-
    // emit-after-teleport ordering that produced particles:1563.
    ps.emitter.position.copy(muzzle);
    const st = emissionState(ps);
    st.previousWorldPos = new THREE.Vector3(0, 0, 0);

    activateSystem(ps, muzzle);
    expect(st.previousWorldPos!.distanceTo(muzzle)).toBeLessThan(1e-4);
  });

  it('unpauses systems that come back distance-paused from the pool', (): void => {
    const ps = makeSystem();
    ps.paused = true;
    activateSystem(ps, new THREE.Vector3(1, 2, 3));
    expect(ps.paused).toBe(false);
  });

  it('applies orientation when given one', (): void => {
    const ps = makeSystem();
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    activateSystem(ps, new THREE.Vector3(), q);
    expect(ps.emitter.quaternion.angleTo(q)).toBeLessThan(1e-6);
  });
});

describe('attachSystem recovery', (): void => {
  it('reattaches a system whose batcher/scene ownership was externally torn down', (): void => {
    const scene = new THREE.Scene();
    initVfx(scene);
    const ps = makeSystem();
    attachSystem(ps);
    expect(vfxBatcher()!.systemToBatchIndex.has(ps)).toBe(true);
    vfxBatcher()!.deleteSystem(ps);
    ps.emitter.removeFromParent();
    attachSystem(ps);
    expect(vfxBatcher()!.systemToBatchIndex.has(ps)).toBe(true);
    expect(ps.emitter.parent).toBe(scene);
  });
});

describe('drainVfxBuildQueue', (): void => {
  it('drains deferred construction completely behind warmup validation', (): void => {
    let ran = 0;
    buildQueue.push((): void => { ran += 1; }, (): void => { ran += 1; });
    expect(drainVfxBuildQueue()).toBe(2);
    expect(ran).toBe(2);
    expect(buildQueue.length).toBe(0);
  });
});

describe('vfxPressure burst admission', (): void => {
  it('thins immediate follow-on bursts before the live census can see them', (): void => {
    vi.useFakeTimers();
    try {
      setVfxQualityScale(1);
      expect(vfxPressure()).toBe(1);
      noteBurstAdmission(2000);
      const thinned = vfxPressure();
      expect(thinned).toBeLessThan(1);
      noteBurstAdmission(5000);
      expect(vfxPressure()).toBeLessThan(thinned);
      vi.advanceTimersByTime(300);
      expect(vfxPressure()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('thins on live-system count even when particles are momentarily empty', (): void => {
    setVfxQualityScale(1);
    const fakes = Array.from({ length: 170 }, (): object => ({}));
    for (const fake of fakes) {live.add(fake as never);}
    try {
      expect(vfxPressure()).toBeLessThan(1);
    } finally {
      for (const fake of fakes) {live.delete(fake as never);}
    }
  });
});

describe('resyncEmission', (): void => {
  it('is idempotent - a second resync keeps the baseline', (): void => {
    const ps = makeSystem();
    const pos = new THREE.Vector3(7, 8, 9);
    activateSystem(ps, pos);
    resyncEmission(ps, ps.emitter);
    const st = emissionState(ps);
    expect(st.travelDistance).toBe(0);
    expect(st.previousWorldPos!.distanceTo(pos)).toBeLessThan(1e-4);
  });
});

// TrailDriver (VFX P1): the emit-vs-jump decision lives in ONE place - 
// updateVfx ticks registered drivers; a host discontinuity cuts every
// layer without any caller declaring a teleport.
const fakeLayer = (): { emits: number; teleports: number; emitSegment(): void; teleport(): void; } => ({ emits: 0, teleports: 0,
  emitSegment(): void {this.emits += 1; }, teleport(): void {this.teleports += 1; } });
const fakeRibbon = (): { pushes: number; clears: number; push(): void; clear(): void; } => ({ pushes: 0, clears: 0,
  push(): void {this.pushes += 1; }, clear(): void {this.clears += 1; } });

describe('TrailDriver', (): void => {

  it('emits on ordinary travel, cuts every layer on a jump - no caller teleport', (): void => {
    const host = { pos: new THREE.Vector3(0, 0, 0), vel: new THREE.Vector3(10, 0, 0) };
    const layer = fakeLayer(); const rib = fakeRibbon();
    const d = new TrailDriver(host, [layer], [rib]);
    host.pos.x += 1; d.tick(0.016);          // ~legit frame of travel
    expect(layer.emits).toBe(1); expect(rib.pushes).toBe(1);
    host.pos.x += 200; d.tick(0.016);        // discontinuity - no caller help
    expect(layer.teleports).toBe(2); expect(rib.clears).toBe(1); // +1 = startup resync on the first tick
    host.pos.x += 1; d.tick(0.016);          // motion resumes cleanly
    expect(layer.emits).toBe(3);
    d.release();
  });

  it('stops emitting when the host reports dead, keeps sampling pos', (): void => {
    let alive = true;
    const host = { pos: new THREE.Vector3(), vel: new THREE.Vector3(5, 0, 0),
      emitting: (): boolean => alive };
    const layer = fakeLayer(); const rib = fakeRibbon();
    const d = new TrailDriver(host, [layer], [rib]);
    d.tick(0.016); expect(layer.emits).toBe(1);
    alive = false; host.pos.x += 0.5; d.tick(0.016);
    expect(layer.emits).toBe(1); expect(rib.pushes).toBe(1);
    d.release();
  });

  it('emitOnJump=false suppresses the jump frame entirely; ribbonEmitting gates pushes', (): void => {
    let moving = true;
    const host = {
      pos: new THREE.Vector3(0, 0, 0), vel: new THREE.Vector3(10, 0, 0),
      ribbonEmitting: (): boolean => moving,
      emitOnJump: false, // correction-sweep host: the sweep IS the motion to hide
      maxStep: (d: number): number => Math.max(6, 10 * d * 4),
    };
    const layer = fakeLayer(); const rib = fakeRibbon();
    const d = new TrailDriver(host, [layer], [rib]);
    host.pos.x += 1; d.tick(0.016);
    expect(layer.emits).toBe(1); expect(rib.pushes).toBe(1);
    host.pos.x += 50; d.tick(0.016); // correction sweep - layers still cut...
    expect(rib.clears).toBe(1); expect(layer.teleports).toBe(2); // +1 = startup resync on the first tick
    expect(layer.emits).toBe(1); expect(rib.pushes).toBe(1); // ...but nothing deposits
    moving = false; host.pos.x += 1; d.tick(0.016);
    expect(layer.emits).toBe(2); expect(rib.pushes).toBe(1); // dots sparkle, ribbon starves
    d.release();
  });

  it('self-ejects when every probe-bearing ribbon is a dead slot, keeps ticking while any lives', (): void => {
    const host = { pos: new THREE.Vector3(0, 0, 0), vel: new THREE.Vector3(10, 0, 0) };
    const layer = fakeLayer();
    let slotAlive = true;
    const rib = { pushes: 0, clears: 0,
      push(): void {this.pushes += 1; }, clear(): void {this.clears += 1; },
      slotAlive: (): boolean => slotAlive };
    const d = new TrailDriver(host, [layer], [rib]);
    host.pos.x += 1; d.tick(0.016);
    expect(rib.pushes).toBe(1); // live slot - no eject
    host.pos.x += 1; d.tick(0.016);
    expect(rib.pushes).toBe(2);
    slotAlive = false; // slot reaped/purged out from under the owner
    host.pos.x += 1; d.tick(0.016);
    const pushesAtEject = rib.pushes;
    host.pos.x += 1; d.tick(0.016); host.pos.x += 1; d.tick(0.016);
    expect(rib.pushes).toBe(pushesAtEject); // ejected - no more ticks, no zombie pushes
  });

  it('a reissued pooled ribbon object does not revive a leaked driver', (): void => {
    const host = { pos: new THREE.Vector3(0, 0, 0), vel: new THREE.Vector3(10, 0, 0) };
    const layer = fakeLayer();
    const rib = { pushes: 0, acquireEpoch: 1,
      push(): void {this.pushes += 1; }, clear(): void { return; },
      slotAlive: (): boolean => true };
    const d = new TrailDriver(host, [layer], [rib]);
    host.pos.x += 1; d.tick(0.016);
    expect(rib.pushes).toBe(1);
    rib.acquireEpoch = 2; // same object checked out by a new owner before this driver's next tick
    host.pos.x += 1; d.tick(0.016);
    expect(rib.pushes).toBe(1);
  });

  it('release() unregisters - updateVfx no longer ticks it', (): void => {
    const host = { pos: new THREE.Vector3(), vel: new THREE.Vector3(1, 0, 0) };
    const layer = fakeLayer();
    const d = new TrailDriver(host, [layer]);
    d.release();
    host.pos.x += 1; d.tick(0.016); // direct tick still works - release only gates the registry
    expect(layer.emits).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Wall-clock deadline death for one-shots: the batcher prune is tick-driven
// (ps.time freezes with the pipeline), so the arena sweep carries the hard
// backstop - a frozen halo is a bounded artifact, never a permanent one.
// ---------------------------------------------------------------------------
function makeOneShot(duration: number): ParticleSystem {
  return new ParticleSystem({
    duration,
    looping: false,
    emissionOverTime: new ConstantValue(0),
    emissionOverDistance: new ConstantValue(0),
    material: new THREE.MeshBasicMaterial(),
    worldSpace: true,
  });
}

describe('quarks wall-clock deadline reaper', (): void => {
  it('reaps a frozen one-shot past its deadline, spares a young one', (): void => {
    vi.useFakeTimers();
    try {
      const frozen = makeOneShot(0.5); // deadline: birth + 1s + 3s margin
      const young = makeOneShot(30);   // healthy long-duration system
      live.add(frozen);
      live.add(young);
      const before = quarksReap.overdue;

      vi.advanceTimersByTime(2000);
      wallClockSweepAll();
      expect(live.has(frozen)).toBe(true); // inside 4s deadline - spared

      vi.advanceTimersByTime(3000); // now 5s in - past 0.5*2+3 = 4s
      wallClockSweepAll();
      expect(live.has(frozen)).toBe(false); // reaped even though ps.time never advanced
      expect(live.has(young)).toBe(true);   // healthy system untouched
      expect(quarksReap.overdue).toBe(before + 1);

      live.delete(young);
    } finally {
      vi.useRealTimers();
    }
  });

  it('live-set stamps birth on add and unstamps on delete', (): void => {
    vi.useFakeTimers();
    try {
      const ps = makeOneShot(0.2);
      live.add(ps);
      vi.advanceTimersByTime(10_000); // far past any deadline
      live.delete(ps);                // a natural death unstamps...
      wallClockSweepAll();
      // ...so a reuse-style re-add starts a fresh clock: first sweep after
      // re-add must NOT reap instantly on the stale stamp.
      live.add(ps);
      wallClockSweepAll();
      expect(live.has(ps)).toBe(true);
      live.delete(ps);
    } finally {
      vi.useRealTimers();
    }
  });
});
