import { wallMs } from '../src/wallClock.ts';
import { describe, it, expect } from 'bun:test';
import { pushRewindSample, renderLagOf, renderLagOfTarget, renderLagBoundOf, RENDER_LAG_MS, REWIND_MS } from '../src/rewind.ts';
import { clampPing, rewindPos } from '../src/claimLedger.ts';
import { parseField } from '../tools/netTerrain.ts';
import { hmHeight } from '../../shared/heightfield.ts';
import type { PlayerState } from '../src/types.ts';

// The rewind buffer is the lag-comp contract: both feeders (position
// reports, server-bot driver) push through pushRewindSample so every
// consumer rewinds the same window.
const P = (x = 0, y = 0, z = 0) => ({ x, y, z });
const fakePlayer = () => ({
  position: P(), history: [] as { t: number; x: number; y: number; z: number; vx: number; vy: number; vz: number }[],
}) as unknown as PlayerState;

describe('pushRewindSample', () => {
  it('appends position snapshots at the sample time', () => {
    const p = fakePlayer();
    p.position = P(1, 2, 3);
    pushRewindSample(p, wallMs(1000));
    expect(p.history).toEqual([{ t: wallMs(1000), x: 1, y: 2, z: 3, vx: 0, vy: 0, vz: 0 }]);
  });

  it('trims samples older than the rewind window', () => {
    const p = fakePlayer();
    pushRewindSample(p, wallMs(1000));
    pushRewindSample(p, wallMs(1000 + REWIND_MS));      // edge: exactly at window - kept
    pushRewindSample(p, wallMs(1000 + REWIND_MS + 1));  // pushes the first out
    expect(p.history.length).toBe(2);
    expect(p.history[0]!.t).toBe(wallMs(1000 + REWIND_MS));
  });

  it('never keeps more than the window worth of samples', () => {
    const p = fakePlayer();
    // Trimming is relative to each pushed timestamp, not wall-clock - 
    // a static buffer keeps whatever was within-window at its last push.
    const t0 = Date.now() - 5000;
    let last = t0;
    for (let i = 0; i < 100; i++) { last = t0 + i * 20; pushRewindSample(p, wallMs(last)); }
    for (const s of p.history) {expect(last - s.t).toBeLessThanOrEqual(REWIND_MS);}
    expect(p.history.length).toBeGreaterThan(0);
    expect(p.history.length).toBeLessThanOrEqual(REWIND_MS / 20 + 1);
  });
});

describe('rewindPos', () => {
  it('returns current position with an empty buffer', () => {
    const p = fakePlayer();
    p.position = P(5, 5, 5);
    expect(rewindPos(p, 100)).toEqual(P(5, 5, 5));
  });

  it('interpolates between samples around the target time', () => {
    const p = fakePlayer();
    const now = Date.now();
    // Wide span: wall-clock drift between the `now` capture and the call
    // scales with the sample gap - at 100ms a 1.5ms wobble is 0.15u past
    // the 0.05 tolerance (the bt11 flake); at 1000ms it is noise.
    p.history = [
      { t: wallMs(now - 2000), x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(now - 1000), x: 10, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    ];
    p.position = P(20, 0, 0);
    const r = rewindPos(p, 1500); // halfway between the two samples
    expect(r.x).toBeCloseTo(5, 1);
  });

  it('clamps to buffer edges instead of extrapolating', () => {
    const p = fakePlayer();
    const now = Date.now();
    p.history = [{ t: wallMs(now - 300), x: 7, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }];
    p.position = P(20, 0, 0);
    // Older than the oldest sample → the oldest sample, not a guess.
    expect(rewindPos(p, 500).x).toBe(7);
    // Newer than the newest sample → live position.
    expect(rewindPos(p, 0).x).toBe(20);
  });

  it('rewinds across the death boundary into the preserved pre-death journal', () => {
    const p = fakePlayer();
    const now = Date.now();
    p.diedAt = now - 1000; // died 1s ago, respawned 500ms ago
    // Live journal: wiped at respawn, reseeded at the spawn point (100,0,100).
    p.history = [{ t: wallMs(now - 500), x: 100, y: 0, z: 100, vx: 0, vy: 0, vz: 0 }];
    p.position = P(100, 0, 100);
    // Preserved pre-death journal: the victim was near x 0-10 before dying.
    p.preDeathHistory = [
      { t: wallMs(now - 2000), x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(now - 1000), x: 10, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    ];
    // A hit fired pre-death rewinds ~1500ms: pre-death instant halfway
    // between the two preserved samples. Without the fallback this clamps
    // to the spawn sample at x=100 - the field-observed 60m void.
    const r = rewindPos(p, 1500);
    expect(r.x).toBeCloseTo(5, 1);
    expect(r.z).toBeCloseTo(0, 1);
  });

  it('corpse-window instants stay on the post-respawn clamp', () => {
    const p = fakePlayer();
    const now = Date.now();
    p.diedAt = now - 1000;
    p.history = [{ t: wallMs(now - 500), x: 100, y: 0, z: 100, vx: 0, vy: 0, vz: 0 }];
    p.position = P(100, 0, 100);
    p.preDeathHistory = [
      { t: wallMs(now - 2000), x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
      { t: wallMs(now - 1000), x: 10, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    ];
    // 750ms back is AFTER diedAt (the victim was dead or respawning) -
    // no valid pre-death position exists; the spawn clamp stands.
    expect(rewindPos(p, 750).x).toBe(100);
  });
});

describe('parseField', () => {
  it('reads the 8-byte w/h header + raw channel layout', () => {
    const buf = new Uint8Array(8 + 4);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 2, true); dv.setUint32(4, 2, true);
    buf[8] = 10; buf[9] = 20; buf[10] = 30; buf[11] = 40;
    const f = parseField(buf)!;
    expect(f.size).toBe(2);
    expect(hmHeight(f, 0, 0)).toBeDefined();
  });

  it('rejects non-square maps (malformed file falls back to default)', () => {
    const buf = new Uint8Array(12);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 2, true); dv.setUint32(4, 4, true);
    expect(parseField(buf)).toBeNull();
  });
});

describe('clampPing', () => {
  it('bounds ping to the rewind window', () => {
    expect(clampPing(-5)).toBe(0);
    expect(clampPing(100)).toBe(100);
    expect(clampPing(60_000)).toBe(400); // forged 60s ping can't rewind the world
  });
});

// Rewind-entitlement hardening: clientStats.renderLag is client-claimed,
// so it's a hint - the ceiling is what the server measures on the path.
describe('renderLag bound', () => {
  const statsP = (renderLagMs: number, renderLag?: Record<string, number>) => ({
    clientStats: { renderLagMs, renderLag, at: Date.now() },
  }) as unknown as PlayerState;

  it('clean link: a claimed 800ms binds to the casual floor, not the claim', () => {
    const bound = renderLagBoundOf(() => 0, () => 0, 'p1'); // perfect link - base RENDER_LAG_MS is the minimum
    expect(bound).toBe(200);
    // The exploit: claim 800 on a clean path - earns the honest base, not 800.
    expect(renderLagOf(statsP(800), bound)).toBe(200);
    expect(renderLagOfTarget(statsP(800, { t1: 800 }), 't1', bound)).toBe(200);
  });

  it('honest claims under the bound pass through', () => {
    const bound = renderLagBoundOf(() => 10, () => 3, 'p1');
    expect(renderLagOf(statsP(100), bound)).toBe(100);
    expect(renderLagOfTarget(statsP(0, { t1: 150 }), 't1', bound)).toBe(150);
  });

  it('bad link: bound still opens to the buffer ceiling', () => {
    // 400ms transit + 150ms jitter - a real bad-link client keeps the
    // window the measured path justifies, clamped to the 500 ceiling
    // (best-practice cap territory: Riot/Valve tune 200-300ms).
    expect(renderLagBoundOf(() => 400, () => 150, 'p1')).toBe(300);
    const bound = renderLagBoundOf(() => 100, () => 20, 'p1'); // 200+200+60=460, clamped to the 300 cap
    expect(bound).toBe(300);
  });

  it('absent/stale stats degrade to the base delay, never above bound', () => {
    const bound = renderLagBoundOf(() => 10, () => 3, 'p1');
    expect(renderLagOf(statsP(undefined as unknown as number), bound)).toBe(RENDER_LAG_MS);
    expect(renderLagOf({ clientStats: { renderLagMs: 800, at: Date.now() - 60_000 } } as unknown as PlayerState, bound)).toBe(RENDER_LAG_MS);
  });
});
