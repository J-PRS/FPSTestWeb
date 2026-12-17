import { describe, expect, it } from 'bun:test';

import { ServerClock } from '../../shared/serverClock.ts';

const ping = (c: ServerClock, clk?: number, rtt = 20): void => {
  // Geometry-perfect probe: the client receives exactly half the nominal
  // RTT after the server stamp, so the raw offset sample is exactly zero.
  c.pingReceived(1000, rtt, 1000 + rtt / 2, clk);
};

describe('server clock feedback control', (): void => {
  it('ignores a one-probe bias spike instead of pumping the clock', (): void => {
    const c = new ServerClock();
    ping(c, 500);
    ping(c, -500);
    expect(Math.abs(c.offsetMs)).toBeLessThan(1);
    expect(c.biasStreak).toBe(1);
  });

  it('invalidation forces a post-freeze reseat and clears persistence', (): void => {
    const c = new ServerClock();
    ping(c, 100);
    c.invalidate();
    expect(c.isSynced).toBe(false);
    expect(c.serverNow(2000)).toBeUndefined();
    expect(c.biasStreak).toBe(0);
  });

  it('applies persistent same-sign asymmetric-link feedback', (): void => {
    const c = new ServerClock();
    ping(c, 100, 300);
    expect(Math.abs(c.offsetMs)).toBeLessThan(1);
    ping(c, 100, 300);
    expect(c.offsetMs).toBeGreaterThan(55);
    expect(c.offsetMs).toBeLessThan(65);
  });

  it('clamps feedback overshoot inside the physical asymmetry bound', (): void => {
    const c = new ServerClock();
    ping(c, -500, 40);
    ping(c, -500, 40);
    expect(c.offsetMs).toBeCloseTo(-20, 5);
  });

  it('does not reseat onto a queue-delayed high-rtt geometry sample', (): void => {
    const c = new ServerClock();
    // Clean zero-offset probes at rtt 40 frame a single backed-up batch:
    // that batch has both a longer echo RTT and a late receipt stamp, making
    // its naive geometry sample -200 even though the clocks never moved.
    c.pingReceived(1000, 40, 1020);
    c.pingReceived(2000, 300, 2350);
    c.pingReceived(3000, 40, 3020);
    expect(Math.abs(c.offsetMs)).toBeLessThan(5);
  });

  it('recovers when the first probe is the queue-delayed one', (): void => {
    const c = new ServerClock();
    c.pingReceived(1000, 300, 1400);
    c.pingReceived(2000, 40, 2020);
    expect(Math.abs(c.offsetMs)).toBeLessThan(5);
  });

  it('prefers echo-paired RTT geometry over lower-rtt bootstrap estimates', (): void => {
    const c = new ServerClock();
    // Bootstrap can only borrow the previous probe's RTT. Once the echo for
    // this exact stamp lands, its geometry is the measurement that must win
    // even when a later bootstrap sample has a nominally smaller RTT.
    c.pingReceived(1000, 20, 1020);
    c.pingReceived(2000, 30, 1715, undefined, true);
    c.pingReceived(3000, 20, 3020);
    expect(c.offsetMs).toBeGreaterThan(250);
  });
  it('freezes the clock against stream-backlog stamps instead of chasing them', (): void => {
    // Prod WT-loss trace shape: honest probes converge, then the reliable
    // stream backlogs under loss - echo RTTs freeze at seconds while ping
    // stamps arrive later and later (sample plunging at wall-clock rate).
    // Every one of those samples is queue garbage; the converged offset
    // must hold within a few ms of truth through the whole storm.
    const c = new ServerClock();
    for (let i = 0; i < 4; i += 1) {ping(c, undefined, 200);}
    expect(Math.abs(c.offsetMs)).toBeLessThan(2);
    // Backlog epoch: stamps genuinely sent at t=1000..1300 but arriving
    // seconds late; the echo channel reports the starved RTT. Geometry of
    // each sample is (1000+3250) - rxAt, sliding negative as rx advances.
    for (let k = 0; k < 10; k += 1) {
      c.pingReceived(1000, 6500, 5000 + k * 3000);
    }
    expect(Math.abs(c.offsetMs)).toBeLessThan(50);
    expect(c.staleDrops).toBeGreaterThan(0);
    // Recovery: fresh honest probes resume steering immediately.
    ping(c, undefined, 200);
    expect(Math.abs(c.offsetMs)).toBeLessThan(2);
  });

  it('still accepts legitimately fat RTTs when no better floor is proven', (): void => {
    // A session that boots straight onto a degraded link must still sync:
    // the floor starts unbounded, so high-but-consistent RTTs pass.
    const c = new ServerClock();
    ping(c, undefined, 800);
    expect(c.isSynced).toBe(true);
    expect(Math.abs(c.offsetMs)).toBeLessThan(2);
    ping(c, undefined, 1200);
    expect(Math.abs(c.offsetMs)).toBeLessThan(2);
  });
});

