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
});
