import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { SnapshotBuffer } from '../entities/remoteSnapshots.js';

// The render position must ride BETWEEN real server snapshots - never the
// newest one (that's jitter-chasing) and never stale past the buffer.

const _pos = new THREE.Vector3();
function sample(buf: SnapshotBuffer, fallback = _pos): { pos: THREE.Vector3; rot: { yaw: number; pitch: number } } {
  const p = new THREE.Vector3();
  const r = { yaw: 0, pitch: 0 };
  buf.sample(p, r, fallback, 0, 0);
  return { pos: p, rot: r };
}

describe('SnapshotBuffer', (): void => {
  it('interpolates between the two snapshots bracketing renderTime', (): void => {
    const buf = new SnapshotBuffer();
    const now = Date.now();
    // 100ms-cadence stream - delay covers one interval, so renderTime
    // (~-166ms) straddles the middle/older pair.
    buf.push(now - 250, {x:0,y:0,z:0}, {yaw:0,pitch:0}, {x:10,y:0,z:0});
    buf.push(now - 150, {x:1,y:0,z:0}, {yaw:0,pitch:0}, {x:10,y:0,z:0});
    buf.push(now - 50, {x:2,y:0,z:0}, {yaw:0,pitch:0}, {x:10,y:0,z:0});
    const { pos } = sample(buf);
    // RenderTime sits between s0 and s1 -> ~0.8-1.0, never at an end
    expect(pos.x).toBeGreaterThan(0.6);
    expect(pos.x).toBeLessThan(1.2);
  });

  it('extrapolates bounded past the newest snapshot instead of freezing', (): void => {
    const buf = new SnapshotBuffer();
    const now = Date.now();
    buf.push(now - 400, {x:0,y:0,z:0}, {yaw:0,pitch:0}, {x:10,y:0,z:0});
    buf.push(now - 200, {x:1,y:0,z:0}, {yaw:0,pitch:0}, {x:10,y:0,z:0});
    // The 200ms gap triggers the cadence-change fast-EMA → delay ~250ms,
    // renderTime lands between the two snaps (~0.65) - inside the buffer,
    // not frozen on an extrapolation clamp.
    const { pos } = sample(buf);
    expect(pos.x).toBeGreaterThan(0.4);
    expect(pos.x).toBeLessThan(1);
  });

  it('covers a tier-suppressed stream instead of freezing on the clamp', (): void => {
    const buf = new SnapshotBuffer();
    const now = Date.now();
    // Interest-tier suppression: snapshots at ~500ms spacing (tier 10).
    // The pre-fix 300ms delay cap left renderTime permanently past the
    // newest snap - far remotes froze on MAX_EXTRAPOLATE and stepped.
    for (let i = 6; i >= 0; i -= 1) {
      buf.push(now - i * 500, {x:(6-i)*10,y:0,z:0}, {yaw:0,pitch:0}, {x:20,y:0,z:0});
    }
    const { pos } = sample(buf);
    // renderTime lands INSIDE the buffer (~600ms back) → smooth lerp
    // between real snaps around x≈40-55, not the newest+clamp (≈72).
    expect(pos.x).toBeGreaterThan(38);
    expect(pos.x).toBeLessThan(60);
  });

  it('stable 20Hz streams settle near measured coverage instead of triple-cadence lag', (): void => {
    const buf = new SnapshotBuffer();
    let serverT = 1_000_000;
    let arrive = 1_000_000;
    for (let i = 0; i < 42; i += 1) {
      serverT += 50;
      arrive += 50;
      buf.push(serverT, { x: i, y: 0, z: 0 }, { yaw: 0, pitch: 0 }, { x: 20, y: 0, z: 0 }, arrive);
    }
    // 50ms coverage + bounded uncertainty is enough: the next packet is
    // due before renderTime crosses the newest snapshot. The old law
    // added another cadence and then BASE+p90 again, settling ~150ms and
    // manufacturing 3-5m ghost-hit epochs at ski speed on a clean LAN.
    expect(buf.interpDelay).toBeGreaterThan(55);
    expect(buf.interpDelay).toBeLessThan(90);
  });

  it('loss bursts do not masquerade as a slower send cadence', (): void => {
    const buf = new SnapshotBuffer();
    let serverT = 1_000_000;
    let arrive = serverT;
    // 20Hz truth plus repeated 500ms loss holes: coverage, not cadence.
    for (let i = 0; i < 42; i += 1) {
      serverT += 50;
      arrive += i % 7 === 6 ? 500 : 50;
      buf.push(serverT, {x:i,y:0,z:0}, {yaw:0,pitch:0}, {x:20,y:0,z:0}, arrive);
    }
    expect(buf.arrivalInterval).toBeLessThan(100);
  });

  it('spanAt names covered bracket width and refuses extrapolated epochs', (): void => {
    const buf = new SnapshotBuffer();
    buf.push(1000, {x:0,y:0,z:0}, {yaw:0,pitch:0}, {x:1,y:0,z:0});
    buf.push(1050, {x:1,y:0,z:0}, {yaw:0,pitch:0}, {x:1,y:0,z:0});
    buf.push(1150, {x:2,y:0,z:0}, {yaw:0,pitch:0}, {x:1,y:0,z:0});
    expect(buf.spanAt(1025)).toBe(50);
    expect(buf.spanAt(1100)).toBe(100);
    expect(buf.spanAt(999)).toBeUndefined();
    expect(buf.spanAt(1151)).toBeUndefined();
  });

});

describe('SnapshotBuffer - extrapolation bounds', (): void => {
  it('coasts past MAX_EXTRAPOLATE on the newest velocity, bounded at 2s', (): void => {
    const buf = new SnapshotBuffer();
    const now = Date.now();
    // Stale feed: last packet arrived 5s ago (arriveMs), same server time.
    buf.push(now - 5000, {x:0,y:0,z:0}, {yaw:0,pitch:0}, {x:10,y:0,z:0}, now - 5000);
    const { pos } = sample(buf);
    // Coast, not freeze: 2s bound × vx=10 → 20 (a freeze would give ~2.5).
    expect(pos.x).toBeCloseTo(20, 0);
    // Diagnostics need the raw overshoot, not just the boolean cap flag:
    // a fresh-wire-but-still-coasting row is the post-gap recovery class.
    expect(buf.renderOvershootMs).toBeGreaterThan(4000);
    expect(buf.newestArrivalAgeMs).toBeGreaterThan(4000);
  });

  it('falls back to the target position with an empty buffer', (): void => {
    const buf = new SnapshotBuffer();
    const fb = new THREE.Vector3(7, 8, 9);
    const { pos } = sample(buf, fb);
    expect(pos.x).toBe(7);
    expect(pos.y).toBe(8);
  });

  it('recycles snapshots on clear without losing state', (): void => {
    const buf = new SnapshotBuffer();
    const now = Date.now();
    buf.push(now - 150, {x:1,y:2,z:3}, {yaw:0,pitch:0}, {x:0,y:0,z:0});
    buf.clear();
    expect(buf.size).toBe(0);
    // Push again - pool reuse must not corrupt new data. Three snaps so
    // the interval-scaled delay straddles a pair rather than clamping.
    buf.push(now - 250, {x:4,y:5,z:6}, {yaw:0,pitch:0}, {x:0,y:0,z:0});
    buf.push(now - 150, {x:5,y:5,z:6}, {yaw:0,pitch:0}, {x:0,y:0,z:0});
    buf.push(now - 50, {x:7,y:5,z:6}, {yaw:0,pitch:0}, {x:0,y:0,z:0});
    const { pos } = sample(buf);
    expect(pos.x).toBeGreaterThan(4);
    expect(pos.x).toBeLessThan(7);
  });

  it('keeps the render clock and timeline monotonic on reordered packets', (): void => {
    const buf = new SnapshotBuffer();
    const now = Date.now();
    // In-order history, then a datagram-lane reorder: an old snapshot
    // arrives after a newer one. It must not rewind the anchor or land
    // unsorted at the tail (the sampler assumes monotonic t).
    buf.push(now - 150, {x:0,y:0,z:0}, {yaw:0,pitch:0}, {x:1,y:0,z:0});
    buf.push(now - 50, {x:10,y:0,z:0}, {yaw:0,pitch:0}, {x:1,y:0,z:0});
    buf.push(now - 100, {x:5,y:0,z:0}, {yaw:0,pitch:0}, {x:1,y:0,z:0});
    // renderTime = latestT + elapsed - delay ≈ (now-50) - 40 = now-90:
    // inside the stale snapshot's window. If it had appended unsorted at
    // the tail the pair scan would read the wrong bracket.
    buf.interpDelay = 40;
    const { pos } = sample(buf);
    expect(pos.x).toBeGreaterThan(5);
    expect(pos.x).toBeLessThan(10);
    expect(buf.size).toBe(3);
  });

  it('re-anchors the render clock after clear() on a rewound server clock', (): void => {
    const buf = new SnapshotBuffer();
    const now = Date.now();
    // Old room's epoch: high tick times.
    buf.push(now - 150, {x:0,y:0,z:0}, {yaw:0,pitch:0}, {x:1,y:0,z:0});
    buf.push(now - 50, {x:10,y:0,z:0}, {yaw:0,pitch:0}, {x:1,y:0,z:0});
    buf.clear();
    // New room rewinds server time (tickSeq resets) - the anchor must
    // follow, not compare against the dead epoch.
    buf.push(now - 150, {x:0,y:0,z:0}, {yaw:0,pitch:0}, {x:1,y:0,z:0});
    buf.push(now - 50, {x:10,y:0,z:0}, {yaw:0,pitch:0}, {x:1,y:0,z:0});
    buf.interpDelay = 40;
    const { pos } = sample(buf);
    expect(pos.x).toBeGreaterThan(0);
    expect(pos.x).toBeLessThan(10);
  });

  it('speed-scales the interp delay - fast movers never ride a 500ms cushion', (): void => {
    const fast = new SnapshotBuffer();
    const walk = new SnapshotBuffer();
    const now = Date.now();
    // Same 250ms arrival stream for both: only the wire velocity differs.
    // delay×speed is rendered error - an 80m/s remote at ~350ms sits ~28m
    // behind truth; the old cap traded cushion for freshness (≤50ms here),
    // which parked the render past the newest snapshot - constant lead.
    // interpDelay slews both ways (~10ms down, ~8ms up per push) - the
    // stream needs enough pushes for either direction to converge.
    for (let i = 29; i >= 0; i -= 1) {
      const t = now - i * 250;
      fast.push(t, {x:(29-i)*20,y:0,z:0}, {yaw:0,pitch:0}, {x:80,y:0,z:0}, t);
      walk.push(t, {x:(29-i)*1,y:0,z:0}, {yaw:0,pitch:0}, {x:3,y:0,z:0}, t);
    }
    // A delay below the cadence parks renderTime PERMANENTLY past the
    // newest snapshot - the body renders ahead of wire truth on
    // extrapolated velocity (WYSIWYG inversion). The cadence floor wins
    // over the speed cap: even an 80m/s remote on a suppressed stream
    // must lag honestly instead of leading fictionally.
    expect(fast.interpDelay).toBeGreaterThanOrEqual(250);
    // Walkers keep the jitter cushion - delay still covers the interval.
    expect(walk.interpDelay).toBeGreaterThan(250);
  });

  it('absorbs arrival jitter as a slew - the render clock never warps', (): void => {
    // WAN packet jitter lands as ±50ms re-anchors on desired. At 30m/s a
    // raw copy is a 1.5m position step per late packet - the visible pop
    // the soak's jerk probe counts. The render clock must chase at a
    // bounded fraction of frame time instead.
    vi.useFakeTimers();
    try {
      let clock = 1_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => clock);
      const buf = new SnapshotBuffer();
      // 50ms server cadence, 30m/s, ~50ms one-way - a healthy stream.
      for (let i = 0; i < 6; i += 1) {
        const t = clock - 250 + i * 50;
        buf.push(t, { x: i * 1.5, y: 0, z: 0 }, { yaw: 0, pitch: 0 }, { x: 30, y: 0, z: 0 }, t + 50);
      }
      buf.interpDelay = 100;
      // Sample 16ms frames; a 60ms-late packet lands mid-sequence.
      let prev = sample(buf).pos.x;
      let maxStep = 0;
      for (let f = 0; f < 20; f += 1) {
        clock += 16;
        if (f === 5) {
          const t = clock - 60;
          buf.push(t, { x: (t - (1_000_000 - 250)) * 0.03, y: 0, z: 0 },
            { yaw: 0, pitch: 0 }, { x: 30, y: 0, z: 0 }, clock);
        }
        const {x} = sample(buf).pos;
        maxStep = Math.max(maxStep, Math.abs(x - prev));
        prev = x;
      }
      // 30m/s × 16ms = 0.48m of real travel; a jittered push must add at
      // most a gentle slew, never a multi-meter step.
      expect(maxStep).toBeLessThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sampleAt reads real history - a reversal beats linear projection', (): void => {
    const buf = new SnapshotBuffer();
    const now = Date.now();
    // The path reverses: 0 → 10 → 5. Projecting newest-vel backward
    // would put the ghost at 5 - (negative); the buffer answers 5.
    buf.push(now - 200, {x:0,y:0,z:0}, {yaw:0,pitch:0}, {x:50,y:0,z:0});
    buf.push(now - 100, {x:10,y:0,z:0}, {yaw:0,pitch:0}, {x:-50,y:0,z:0});
    buf.push(now - 50, {x:5,y:0,z:0}, {yaw:0,pitch:0}, {x:-50,y:0,z:0});
    const out = new THREE.Vector3();
    // t halfway through the reversal leg: midpoint of 10→5 = 7.5.
    expect(buf.sampleAt(now - 75, out)).toBe(true);
    expect(out.x).toBeCloseTo(7.5, 1);
    // Future of newest = bounded extrapolation along the newest vel.
    expect(buf.sampleAt(now + 100, out)).toBe(true);
    expect(out.x).toBeLessThan(5);
    // Before the oldest snapshot pins to it.
    expect(buf.sampleAt(now - 500, out)).toBe(true);
    expect(out.x).toBe(0);
    // Empty buffer declines - callers fall back to wire projection.
    expect(new SnapshotBuffer().sampleAt(0, out)).toBe(false);
  });

  it('keeps the yaw lerp on the shortest arc across ±PI', (): void => {
    const buf = new SnapshotBuffer();
    const now = Date.now();
    // Snap pair wrapping through PI: -3.0 → +3.0 should pass through ±PI,
    // not swing backward through 0
    buf.push(now - 150, {x:0,y:0,z:0}, {yaw:-3,pitch:0}, {x:0,y:0,z:0});
    buf.push(now - 50, {x:0,y:0,z:0}, {yaw:3,pitch:0}, {x:0,y:0,z:0});
    const { rot } = sample(buf);
    expect(Math.abs(rot.yaw)).toBeGreaterThan(2.9);
  });
});
