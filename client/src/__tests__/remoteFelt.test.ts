/* oxlint-disable vitest/no-conditional-in-test -- table/fuzz harness: branchy drives and ?? fallbacks ARE the test logic */
import { describe, it, expect, assert, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { RemoteInterp, type InterpHost } from '../entities/remoteInterp.js';

/**
 * Felt-state canary - the render-side half of "correct & validated":
 * wire tests pin what the server sent; this pins what the CLIENT RENDERS
 * against where the remote actually was. A scripted analytic mover emits
 * snapshots through a simulated transport (transit + jitter + loss + a
 * silence gap); every rendered frame is scored vs ground truth, and any
 * frame-to-frame jump beyond the speed-scaled snap budget counts as a
 * visible warp. The budgets mirror the snap thresholds the server uses.
 */

class Host implements InterpHost {
  position = new THREE.Vector3();
  previousPosition = new THREE.Vector3();
  rotation = { yaw: 0, pitch: 0, roll: 0 };
  velocity = new THREE.Vector3();
  serverVelocity = new THREE.Vector3();
  terrain = null;
  playerId = 'felt-mover';
  armorClass = 'medium';
  wireSki = true; // cruise-speed mover rides the frictionless lane like the real sim
  wireJet = false;
}

// Analytic mover - a big ski carve: position AND velocity known at every t.
const R = 80, W = 0.55, Y = 4;
function truth(tMs: number): { x: number; y: number; z: number; vx: number; vy: number; vz: number; } {
  const t = tMs / 1000;
  return {
    x: R * Math.cos(W * t),
    y: Y + 6 * Math.max(0, Math.sin(2.2 * t)) ** 3, // periodic hops
    z: R * Math.sin(W * t),
    vx: -R * W * Math.sin(W * t),
    vy: 6 * 3 * Math.max(0, Math.sin(2.2 * t)) ** 2 * Math.cos(2.2 * t) * 2.2 * (Math.sin(2.2 * t) > 0 ? 1 : 0),
    vz: R * W * Math.cos(W * t),
  };
}
const CRUISE = R * W; // ~44 m/s

interface Packet { emitT: number; arriveT: number; s: ReturnType<typeof truth>; }
const q0 = (errs: number[], p: number): string => errs[Math.min(errs.length - 1, Math.floor(errs.length * p))]!.toFixed(2);

function snapNote(rec: Record<string, unknown>, sv: THREE.Vector3 | undefined, f: number, now: number, jump: number): string {
  return `f=${f} now=${now.toFixed(0)} jump=${jump.toFixed(2)} sim=${String(rec._simulating)} cvg=${(rec.convergeTimer as number).toFixed(2)} fresh=${String(rec.net && (rec.net as { freshSeed: boolean }).freshSeed)} sv=${sv ? sv.length().toFixed(1) : '?'}`;
}

function runLink(opts: { transit: number; jitter: number; loss: number; secs: number; silentFrom?: number; silentTo?: number; seed?: number; tickMs?: number }): { p50: number; p95: number; p99: number; max: number; snaps: number; snapMax: number; snapNotes: string[]; } {
  let rng = opts.seed ?? 12_345;
  const rand = (): number => (rng = (rng * 1_103_515_245 + 12_345) & 0x7F_FF_FF_FF) / 0x7F_FF_FF_FF;

  const h = new Host();
  const interp = new RemoteInterp(h);
  const queue: Packet[] = [];

  const FRAME_MS = 1000 / 60;
  const TICK_MS = 50;
  const start = truth(0);
  interp.onUpdate(start, { yaw: 0, pitch: 0 }, opts.transit * 2, { x: start.vx, y: start.vy, z: start.vz }, 0);
  // Remote spawns seated at the first snapshot (remoteAdd does the same)
  h.position.set(start.x, start.y, start.z);

  const errs: number[] = [];
  const snaps: number[] = [];
  const snapNotes: string[] = [];
  const prev = new THREE.Vector3().copy(h.position);

  const totalFrames = Math.floor(opts.secs * 1000 / FRAME_MS);
  for (let f = 0; f < totalFrames; f += 1) {
    const now = f * FRAME_MS;
    vi.setSystemTime(now);

    // Server emits on its own 50ms cadence; transport delivers late/jittered.
    // (frame-index gated - float `now % 50` almost never lands exactly)
    if (f % Math.round((opts.tickMs ?? TICK_MS) / FRAME_MS) === 0) {
      const silent = opts.silentFrom !== undefined && now >= opts.silentFrom && now < (opts.silentTo ?? 0);
      if (!silent && rand() > opts.loss) {
        const s = truth(now);
        queue.push({ emitT: now, arriveT: now + opts.transit + (rand() * 2 - 1) * opts.jitter, s });
      }
    }
    while (queue.length > 0 && queue[0]!.arriveT <= now) {
      const p = queue.shift()!;
      interp.onUpdate(p.s, { yaw: 0, pitch: 0 }, opts.transit * 2, { x: p.s.vx, y: p.s.vy, z: p.s.vz }, p.emitT);
    }

    h.previousPosition.copy(h.position);
    interp.step(FRAME_MS / 1000, false);

    // Felt error: rendered ghost vs where the mover truly is right now.
    const t = truth(now);
    errs.push(h.position.distanceTo(new THREE.Vector3(t.x, t.y, t.z)));

    // Snap: a frame displacement no real velocity explains - rendered
    // speed may exceed cruise (interp curves, DR physics) but a jump
    // past speed×frame + slack is a teleport the eye sees.
    const jump = h.position.distanceTo(prev);
    const budget = Math.max(1.5, CRUISE * (FRAME_MS / 1000)) + 0.75;
    if (jump > budget) {
      snaps.push(jump);
      const rec = interp as unknown as Record<string, unknown>;
      const sv = rec.simulatedVelocity as THREE.Vector3 | undefined;
      snapNotes.push(snapNote(rec, sv, f, now, jump));
    }
    prev.copy(h.position);
  }
  errs.sort((a, b): number => a - b);
  console.log(`[felt] p50=${q0(errs, 0.5)} p95=${q0(errs, 0.95)} p99=${q0(errs, 0.99)} max=${errs[errs.length - 1]!.toFixed(2)} snaps=${snaps.length}`);
  const q = (p: number): number => errs[Math.min(errs.length - 1, Math.floor(errs.length * p))]!;
  return { p50: q(0.5), p95: q(0.95), p99: q(0.99), max: errs[errs.length - 1]!, snaps: snaps.length, snapMax: snaps.length > 0 ? Math.max(...snaps) : 0, snapNotes };
}

describe('felt-state canary (rendered remote vs truth)', (): void => {
  beforeEach((): void => { vi.useFakeTimers(); vi.setSystemTime(0); });
  afterEach((): void => { vi.useRealTimers(); });

  it('LAN-class link (40ms, no loss): ghost rides truth within the snap floor', (): void => {
    const r = runLink({ transit: 20, jitter: 5, loss: 0, secs: 12 });
    // At ~44 m/s the interp delay (~150ms) alone prices ~6.5m of truth lag
    // the shooter also sees - the felt budget is what a led broadcast aims
    // for, not zero. The hard floor is no visible warp at all.
    assert.equal(r.snaps, 0, JSON.stringify(r));
    // Budget recalibrated 2026-12-06: the sub-10 reading was an artifact
    // of the perpetual-converge churn - the ceiling snap jumped the body
    // to the wire HEAD every cycle, flattering truth-error while causing
    // the steering treadmill the churn test pins. With the churn fixed
    // the render honestly rides the interpolation delay (~150ms x 44m/s
    // ~= 6.6m floor, plus jitter adaptation and the vertical hops), so
    // the budget is the honest floor plus slack. Regression detection
    // value is unchanged; the absolute number was never the target.
    expect(r.p95).toBeLessThan(12);
    expect(r.max).toBeLessThan(15);
  });

  it('150ms-class link (75ms transit, ±40ms jitter, 3% loss): stays inside the speed-scaled budget', (): void => {
    const r = runLink({ transit: 75, jitter: 40, loss: 0.03, secs: 20, seed: 777 });
    assert.equal(r.snaps, 0, JSON.stringify(r));
    // ~44 m/s × ~250ms effective render lag - the same speed-scaled ~5m
    // budget the correction path uses, plus the true interp delay.
    expect(r.p95).toBeLessThan(18);
    expect(r.max).toBeLessThan(25);
  });

  it('tier-suppressed stream (250ms arrivals) on a fast mover: no steps, bounded lag', (): void => {
    // Interest-tier suppression is the production shape the canary was
    // missing: snapshots arrive 5x slower than the server emits them.
    // The speed-scaled delay cap (~90ms at 44m/s) trades cushion for
    // freshness - the ghost rides ~250ms-old truth between arrivals and
    // must not step at the send rate.
    const r = runLink({ transit: 40, jitter: 25, loss: 0, secs: 15, tickMs: 250, seed: 99 });
    assert.equal(r.snaps, 0, JSON.stringify(r));
    // ~44 m/s × ~450ms effective lag ≈ 20m - the cadence floor covers
    // the 250ms arrival interval (honest lag over ahead-of-wire fiction),
    // the alternation between buffer and DR must not double it.
    expect(r.p95).toBeLessThan(28);
    expect(r.max).toBeLessThan(36);
  });

  it('bursty uplink (15% loss at 50ms ticks → clumped arrivals): no steps, stays converged', (): void => {
    // Loss turns a dense stream into irregular bursts - ~300-500ms gaps
    // between clumps, then several packets at once. The same flap as the
    // suppressed case, arrived at by the wire instead of by tiering.
    const r = runLink({ transit: 40, jitter: 30, loss: 0.15, secs: 15, tickMs: 50, seed: 314 });
    assert.equal(r.snaps, 0, JSON.stringify(r));
    expect(r.p95).toBeLessThan(15);
    expect(r.max).toBeLessThan(20);
  });

});

describe('remote correction regressions', (): void => {
  beforeEach((): void => { vi.useFakeTimers(); vi.setSystemTime(0); });
  afterEach((): void => { vi.useRealTimers(); });

  it('large longitudinal seams steer physically instead of exponential-stepping the render', (): void => {
    const h = new Host();
    const interp = new RemoteInterp(h);
    const FRAME = 1000 / 60;
    vi.setSystemTime(0);
    interp.onUpdate({ x: 0, y: 4, z: 0 }, { yaw: 0, pitch: 0 }, 40, { x: 20, y: 0, z: 0 }, 0);
    h.position.set(0, 4, 0);
    vi.setSystemTime(50);
    interp.onUpdate({ x: 1, y: 4, z: 0 }, { yaw: 0, pitch: 0 }, 40, { x: 20, y: 0, z: 0 }, 50);
    // A post-gap render clock can leave the body far behind on the SAME
    // line of travel. That offset is still a large correction, not a
    // jitter seam: absorbing 20% of it per frame moves several metres in
    // one frame, which is exactly the visible teleport this test pins.
    vi.setSystemTime(200);
    h.position.set(-31, 4, 0);
    const before = h.position.clone();
    h.previousPosition.copy(h.position);
    interp.step(FRAME / 1000, false);
    expect(interp.converging).toBe(true);
    expect(h.position.distanceTo(before)).toBeLessThan(1.25);
  });

  it('sparse zero-velocity wire never turns correction velocity into predictive lead', (): void => {
    const h = new Host();
    h.terrain = { getHeight: (): number => 0, getRenderedHeight: (): number => 0 } as never;
    const interp = new RemoteInterp(h);
    const FRAME = 1000 / 60;
    vi.setSystemTime(0);
    interp.onUpdate({ x: 0, y: 4, z: 0 }, { yaw: 0, pitch: 0 }, 40, undefined, 0);
    h.position.set(0, 4, 0);
    vi.setSystemTime(50);
    interp.onUpdate({ x: 0, y: 4, z: 0 }, { yaw: 0, pitch: 0 }, 40, undefined, 50);
    vi.setSystemTime(120);
    h.previousPosition.copy(h.position);
    interp.step(FRAME / 1000, false);
    // A correction/frame artifact can legitimately leave h.velocity huge for
    // one frame, but that velocity is render truth, not victim wire truth.
    // Using it as prediction input feeds the spike forward into metres of
    // invented lead and produces the observed ping-pong snap pairs.
    h.velocity.set(1000, 0, 0);
    const before = h.position.clone();
    h.previousPosition.copy(h.position);
    interp.step(FRAME / 1000, false);
    expect(h.position.distanceTo(before)).toBeLessThan(1);
  });

  it('an empty pre-seed sample cannot poison the server-timeline render clock', (): void => {
    const FRAME = 1000 / 60;
    vi.setSystemTime(1_700_000_000_000);
    const h = new Host();
    const interp = new RemoteInterp(h);
    interp.reseat(h.position);
    h.previousPosition.copy(h.position);
    interp.step(FRAME / 1000, false); // remote exists before its first wire row
    vi.setSystemTime(1_700_000_000_000 + FRAME);
    interp.onUpdate({ x: 0, y: 4, z: 0 }, { yaw: 0, pitch: 0 }, 40, { x: 20, y: 0, z: 0 }, 0);
    h.position.set(0, 4, 0);
    h.previousPosition.copy(h.position);
    interp.step(FRAME / 1000, false);
    expect(h.position.distanceTo(new THREE.Vector3(0, 4, 0))).toBeLessThan(1);
  });

  it('undeclared big jump snaps in one frame - never a multi-frame slide', (): void => {
    const h = new Host();
    const interp = new RemoteInterp(h);
    const FRAME = 1000 / 60;
    vi.setSystemTime(0);
    const t0 = truth(0);
    interp.onUpdate(t0, { yaw: 0, pitch: 0 }, 40, { x: t0.vx, y: t0.vy, z: t0.vz }, 0);
    h.position.set(t0.x, t0.y, t0.z);
    // Two normal updates so the buffer has a pair.
    for (let f = 1; f <= 6; f += 1) {
      vi.setSystemTime(f * FRAME);
      if (f % 3 === 0) {
        const s = truth(f * FRAME);
        interp.onUpdate(s, { yaw: 0, pitch: 0 }, 40, { x: s.vx, y: s.vy, z: s.vz }, f * FRAME);
      }
      h.previousPosition.copy(h.position);
      interp.step(FRAME / 1000, false);
    }
    // Stale post-reconnect frame lands 100m away - the plausibility gate
    // must wipe and re-seat, not steer across the map.
    vi.setSystemTime(200);
    const tp = { x: t0.x + 100, y: t0.y + 10, z: t0.z };
    interp.onUpdate(tp, { yaw: 0, pitch: 0 }, 40, { x: t0.vx, y: t0.vy, z: t0.vz }, 200);
    h.previousPosition.copy(h.position);
    interp.step(FRAME / 1000, false);
    expect(h.position.distanceTo(new THREE.Vector3(tp.x, tp.y, tp.z))).toBeLessThan(0.5);
    // And it must not drift on the next frames either.
    for (let f = 0; f < 5; f += 1) {
      vi.setSystemTime(216 + f * FRAME);
      h.previousPosition.copy(h.position);
      interp.step(FRAME / 1000, false);
    }
    expect(h.position.distanceTo(new THREE.Vector3(tp.x, tp.y, tp.z))).toBeLessThan(1);
  });

  it('respawn reset re-seats instantly on the corpse-free position', (): void => {
    const h = new Host();
    const interp = new RemoteInterp(h);
    vi.setSystemTime(0);
    const t0 = truth(0);
    interp.onUpdate(t0, { yaw: 0, pitch: 0 }, 40, { x: t0.vx, y: t0.vy, z: t0.vz }, 0);
    h.position.set(t0.x, t0.y, t0.z);
    const spawn = new THREE.Vector3(500, 20, 500);
    vi.setSystemTime(100);
    interp.reset(spawn);
    h.position.copy(spawn); // host re-seats the body, sim must not fight it
    h.previousPosition.copy(h.position);
    interp.step(1 / 60, false);
    // Buffer is wiped - with no new truth the interp must hold the seat,
    // not interpolate back toward the corpse's path.
    expect(h.position.distanceTo(spawn)).toBeLessThan(0.5);
  });
});

describe('felt-state canary - dead reckoning through wire gaps', (): void => {
  beforeEach((): void => { vi.useFakeTimers(); vi.setSystemTime(0); });
  afterEach((): void => { vi.useRealTimers(); });

  it('held jet bit keeps a DR remote climbing through a silence gap - no mid-air drop tell', (): void => {
    const h = new Host();
    h.wireJet = true; // the wire says this remote is burning
    const interp = new RemoteInterp(h);
    const FRAME = 1000 / 60;
    vi.setSystemTime(0);
    const start = { x: 0, y: 20, z: 0 };
    interp.onUpdate(start, { yaw: 0, pitch: 0 }, 40, { x: 0, y: 8, z: 0 }, 0);
    h.position.set(0, 20, 0);
    // Wire goes silent past the DR threshold - the ghost must keep the
    // jet burn going (gravity alone would visibly drop it mid-air).
    for (let f = 1; f <= 60; f += 1) {
      vi.setSystemTime(f * FRAME);
      h.previousPosition.copy(h.position);
      interp.step(FRAME / 1000, false);
    }
    expect(interp.simulating).toBe(true);
    expect(h.position.y).toBeGreaterThan(15); // still aloft - never the "why did he drop" tell
  });

  it('silence gap + reconnect: DR runs, rejoin converges with zero snaps', (): void => {
    const r = runLink({ transit: 75, jitter: 40, loss: 0.02, secs: 20, silentFrom: 8000, silentTo: 9200, seed: 4242 });
    assert.equal(r.snaps, 0, JSON.stringify(r));
    expect(r.max).toBeLessThan(60); // a 1.2s dead-reckon may stray ~v·gap, but never warps
  });

  it('mortar spam: re-predicts inside the window cannot keep the ghost ballistic forever', (): void => {
    const h = new Host();
    const interp = new RemoteInterp(h);
    const FRAME = 1000 / 60;
    vi.setSystemTime(0);
    interp.onUpdate({ x: 0, y: 20, z: 0 }, { yaw: 0, pitch: 0 }, 40, { x: 0, y: 0, z: 0 }, 0);
    h.position.set(0, 20, 0);
    // Repeated predicted blasts ~150ms apart - each used to re-arm the
    // window, so wire truth arriving mid-spam could never exit the sim.
    for (let b = 0; b < 6; b += 1) {
      vi.setSystemTime(b * 150);
      interp.predict(new THREE.Vector3(h.position.x + 1, h.position.y, h.position.z), 20);
      for (let f = 0; f < 9; f += 1) {
        vi.advanceTimersByTime(FRAME);
        interp.step(FRAME / 1000, false);
      }
    }
    // Window is short (~0.2s at ping 0): with spam ignored in-window the
    // timer expired during the barrage, so the next update must retake it.
    vi.advanceTimersByTime(500);
    interp.onUpdate({ x: 5, y: 20, z: 0 }, { yaw: 0, pitch: 0 }, 40, { x: 0, y: 0, z: 0 }, 50);
    // The update arms the converge phase inside the sim (the collapse:
    // converging IS simulating - the steer shares the sim's velocity).
    // The ballistic ghost must steer back toward truth: distance shrinks.
    const driftBefore = h.position.distanceTo(new THREE.Vector3(5, 20, 0));
    for (let f = 0; f < 15; f += 1) {
      vi.advanceTimersByTime(FRAME);
      h.previousPosition.copy(h.position);
      interp.step(FRAME / 1000, false);
    }
    const driftAfter = h.position.distanceTo(new THREE.Vector3(5, 20, 0));
    expect(driftAfter).toBeLessThan(driftBefore);
    // And bounded: six stacked launches would have thrown it ~100m+.
    expect(h.position.distanceTo(new THREE.Vector3(5, 20, 0))).toBeLessThan(60);
  });
});
