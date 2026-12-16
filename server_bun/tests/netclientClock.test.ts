import { describe, expect, it } from 'bun:test';

import { NetClient } from '../../tools/netbot/netClient.ts';

describe('netclient server clock sync', (): void => {
  it('uses the browser persistence-gated clk feedback', (): void => {
    const nc = new NetClient('ws://unused', 'clocktest');
    // High enough that the physical asymmetry bound does not clamp the
    // proportional correction this test isolates.
    nc.pingMs = 300;
    nc.onMessage({ type: 'ping', timestamp: Date.now(), clk: 29 });
    nc.onMessage({ type: 'ping', timestamp: Date.now(), clk: 100 });
    const before = (nc.serverNowMs() ?? 0) - Date.now();
    nc.onMessage({ type: 'ping', timestamp: Date.now(), clk: 100 });
    const after = (nc.serverNowMs() ?? 0) - Date.now();
    expect(after - before).toBeGreaterThan(55);
    expect(after - before).toBeLessThan(65);
    expect(nc.clockSampleMs).toBeDefined();
    expect(nc.clockBiasMs).toBe(100);
  });
});
