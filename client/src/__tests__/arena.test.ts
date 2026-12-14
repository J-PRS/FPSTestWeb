// TransientArena contract tests - the guarantees that make permanent
// visual trash inexpressible. Each test uses fresh arrays (registration
// is keyed by array identity) so module-global arena state needs no reset.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { registerFxSystem, arenaTick, scorchEarth, arenaStats, onWallClockSweep, wallClockSweepAll, setReaperPlaybackGate, type TransientFx } from '../effects/arena.js';

function fakeFx(): TransientFx & { updates: number; disposes: number } {
  return {
    dead: false,
    updates: 0,
    disposes: 0,
    update(): void { this.updates += 1; },
    dispose(): void { this.disposes += 1; },
  };
}

const CAM = { x: 0, y: 0, z: 0 };

describe('TransientArena', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('adopts whatever is pushed into a registered array - the push IS the spawn', () => {
    const arr: TransientFx[] = [];
    registerFxSystem({ name: 't-adopt', arr, ttlMs: 5000 });
    const obj = fakeFx();
    arr.push(obj); // no arena call at the spawn site - migration-free by design
    arenaTick(0.1, CAM);
    expect(obj.updates).toBe(1);
    expect(arr).toHaveLength(1);
  });

  it('reaps at the wall-clock deadline even if update() never advances age', () => {
    const arr: TransientFx[] = [];
    registerFxSystem({ name: 't-deadline', arr, ttlMs: 100 });
    const obj = fakeFx();
    arr.push(obj);
    // A broken object: update runs but nothing ever dies it (the frozen
    // scorch shape - age never reaches the self-death threshold).
    vi.setSystemTime(0);
    arenaTick(0.1, CAM);
    expect(arr).toHaveLength(1);
    vi.advanceTimersByTime(200); // performance.now follows fake timers
    arenaTick(0.1, CAM);
    expect(arr).toHaveLength(0);
    expect(obj.disposes).toBe(1);
  });

  it('a throwing update kills only itself - lane neighbors keep ticking', () => {
    const arr: TransientFx[] = [];
    registerFxSystem({ name: 't-throw', arr, ttlMs: 5000 });
    const thrower = fakeFx();
    thrower.update = (): void => { throw new Error('wedged'); };
    const healthy = fakeFx();
    arr.push(thrower, healthy);
    arenaTick(0.1, CAM);
    expect(thrower.dead).toBe(true);
    expect(arr).toHaveLength(1); // thrower disposed+removed this same pass
    expect(arr[0]).toBe(healthy);
    expect(healthy.updates).toBe(1);
    // and keeps ticking next frame without the poison neighbor
    arenaTick(0.1, CAM);
    expect(healthy.updates).toBe(2);
  });

  it('scorchEarth disposes every registered system in one call', () => {
    const a: TransientFx[] = [];
    const b: TransientFx[] = [];
    registerFxSystem({ name: 't-earth-a', arr: a, ttlMs: 60_000 });
    registerFxSystem({ name: 't-earth-b', arr: b, ttlMs: 60_000 });
    const oa = fakeFx(); const ob = fakeFx();
    a.push(oa); b.push(ob);
    arenaTick(0.1, CAM); // adoption pass
    const dropped = scorchEarth();
    expect(dropped).toBeGreaterThanOrEqual(2);
    expect(a).toHaveLength(0);
    expect(b).toHaveLength(0);
    expect(oa.disposes + ob.disposes).toBe(2);
  });

  it('the fxTicks+0 wedge itself: never-ticked entries die by sweep alone', () => {
    // THE 2026-12-14 conviction shape - fx stage never ran once, entries
    // piled up unadopted. The sweep must adopt-then-reap without a single
    // arenaTick: death may not depend on the health of the frame loop.
    const arr: TransientFx[] = [];
    registerFxSystem({ name: 't-wedgezero', arr, ttlMs: 100 });
    arr.push(fakeFx(), fakeFx(), fakeFx()); // network pushes keep arriving, no tick ever
    vi.advanceTimersByTime(150);
    wallClockSweepAll(); // first contact ADOPTS - deadline starts here, since
    // a healthy system's entries are never unadopted at sweep time, grace
    // costs nothing and insta-reaping unknowns could kill a 16ms-old spawn
    expect(arr).toHaveLength(3);
    vi.advanceTimersByTime(150); // now past the adoption deadline
    wallClockSweepAll();
    expect(arr).toHaveLength(0); // bounded death: ttl+cadence worst case
  });

  it('the wall-clock reaper collects past-deadline entries when tick never runs', () => {
    const arr: TransientFx[] = [];
    registerFxSystem({ name: 't-wedged', arr, ttlMs: 100 });
    const obj = fakeFx();
    arr.push(obj);
    vi.setSystemTime(0);
    arenaTick(0.1, CAM); // adopt once, then the fx stage "wedges" - no more ticks
    vi.advanceTimersByTime(200); // past the deadline; the fx stage stays wedged
    wallClockSweepAll(); // the interval body - driven directly, timer wiring is trivial
    expect(arr).toHaveLength(0);
    expect(obj.disposes).toBe(1);
  });

  it('cap force-deads the oldest entries past the ceiling', () => {
    const arr: TransientFx[] = [];
    registerFxSystem({ name: 't-cap', arr, ttlMs: 60_000, cap: 2 });
    const objs = [fakeFx(), fakeFx(), fakeFx(), fakeFx()];
    arr.push(...objs);
    arenaTick(0.1, CAM);
    expect(arr.length).toBeLessThanOrEqual(2);
    expect(objs[0]!.dead).toBe(true); // oldest died first
  });

});

describe('TransientArena gates and budgets', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('the playback gate preserves frozen frames - and reopening collects', () => {
    // Deliberate demo pause: frozen fx are the CONTENT. The sweep must
    // stand down while gated, then collect the overdue the moment the
    // gate reopens (user ESCs back to live play).
    const arr: TransientFx[] = [];
    registerFxSystem({ name: 't-gate', arr, ttlMs: 100 });
    arr.push(fakeFx());
    setReaperPlaybackGate(() => true);
    try {
      vi.advanceTimersByTime(200); // well past deadline
      wallClockSweepAll();
      expect(arr).toHaveLength(1); // paused frame survives
    } finally {
      setReaperPlaybackGate(() => false);
    }
    // the gated sweeps never adopted it, so the first open sweep ADOPTS
    // (deadline = now + ttl) - full grace, matching the wedge-zero contract
    wallClockSweepAll();
    expect(arr).toHaveLength(1);
    vi.advanceTimersByTime(200);
    wallClockSweepAll();
    expect(arr).toHaveLength(0); // and now collection lands
  });

  it('msCap marks entries past the frame budget as exhausted', () => {
    const arr: TransientFx[] = [];
    const seen: boolean[] = [];
    registerFxSystem({
      name: 't-mscap', arr, ttlMs: 5000, msCap: -1, // negative: budget always exhausted
      tick: (obj, dt, cam, exhausted): void => { seen.push(Boolean(exhausted)); obj.update(dt); },
    });
    arr.push(fakeFx(), fakeFx());
    arenaTick(0.1, CAM);
    expect(seen).toHaveLength(2);
    expect(seen.every((e): boolean => e)).toBe(true);
  });

  it('wall-clock sweep hooks survive a throwing neighbor hook', () => {
    let ran = 0;
    onWallClockSweep((): void => { throw new Error('broken sweep'); });
    onWallClockSweep((): void => { ran += 1; });
    wallClockSweepAll();
    expect(ran).toBeGreaterThan(0);
  });

  it('arenaStats reports live vs tracked per system', () => {
    const arr: TransientFx[] = [];
    registerFxSystem({ name: 't-stats', arr, ttlMs: 5000 });
    arr.push(fakeFx());
    arenaTick(0.1, CAM);
    const s = arenaStats()['t-stats'];
    expect(s?.live).toBe(1);
    expect(s?.tracked).toBe(1);
  });
});
